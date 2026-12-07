-- Restaura o corpo da 013 no schema privado e a porta de acesso da 015.
BEGIN;

DO $migration$
BEGIN
IF EXISTS (
    SELECT FROM pg_attribute
    WHERE attrelid = 'public.product_daily_snapshots'::regclass
      AND attname = 'sold_30_days_floor' AND NOT attisdropped
) THEN
    RETURN;
END IF;

CREATE OR REPLACE FUNCTION ssp_private.ingest_shopee_batch(payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    item            JSONB;
    model           JSONB;
    shop            JSONB;
    n_products      INT := 0;
    n_snapshots     INT := 0;
    n_models        INT := 0;
    n_item_models   INT;
BEGIN
    -- shop (se vier agregado do /shop/get_shop_base)
    shop := payload -> 'shop';
    IF shop IS NOT NULL AND _ssp_num(shop, 'shopid') IS NOT NULL THEN
        INSERT INTO competitor_shops
            (shop_id, shop_name, location, rating_star, response_rate,
             follower_count, is_official_shop, updated_at)
        VALUES (
            _ssp_num(shop, 'shopid')::BIGINT,
            shop ->> 'name',
            shop ->> 'location',
            _ssp_num(shop, 'rating_star'),
            _ssp_num(shop, 'response_rate'),
            _ssp_num(shop, 'follower_count')::INT,
            COALESCE((shop ->> 'is_official_shop')::BOOLEAN, FALSE),
            now()
        )
        ON CONFLICT (shop_id) DO UPDATE SET
            shop_name        = COALESCE(EXCLUDED.shop_name, competitor_shops.shop_name),
            location         = COALESCE(EXCLUDED.location, competitor_shops.location),
            rating_star      = COALESCE(EXCLUDED.rating_star, competitor_shops.rating_star),
            response_rate    = COALESCE(EXCLUDED.response_rate, competitor_shops.response_rate),
            follower_count   = COALESCE(EXCLUDED.follower_count, competitor_shops.follower_count),
            is_official_shop = COALESCE((shop ->> 'is_official_shop')::BOOLEAN, competitor_shops.is_official_shop),
            updated_at       = now();
    END IF;

    -- itens (cada um num bloco: um item ruim não derruba o lote)
    FOR item IN SELECT * FROM jsonb_array_elements(payload -> 'items') LOOP
        IF _ssp_num(item, 'itemid') IS NULL THEN
            CONTINUE;
        END IF;

        n_item_models := 0;
        BEGIN
            -- upsert da loja embutida no item, se houver
            IF _ssp_num(item, 'shopid') IS NOT NULL THEN
                INSERT INTO competitor_shops (shop_id, updated_at)
                VALUES (_ssp_num(item, 'shopid')::BIGINT, now())
                ON CONFLICT (shop_id) DO NOTHING;
            END IF;

            INSERT INTO monitored_products
                (item_id, shop_id, name, ctime, category_id, image_url, updated_at)
            VALUES (
                _ssp_num(item, 'itemid')::BIGINT,
                _ssp_num(item, 'shopid')::BIGINT,
                item ->> 'name',
                _ssp_num(item, 'ctime')::BIGINT,
                _ssp_num(item, 'catid', -1)::BIGINT, -- path de categorias → folha
                item ->> 'image',
                now()
            )
            ON CONFLICT (item_id) DO UPDATE SET
                shop_id     = COALESCE(EXCLUDED.shop_id, monitored_products.shop_id),
                name        = COALESCE(EXCLUDED.name, monitored_products.name),
                ctime       = COALESCE(EXCLUDED.ctime, monitored_products.ctime),
                category_id = COALESCE(EXCLUDED.category_id, monitored_products.category_id),
                image_url   = COALESCE(EXCLUDED.image_url, monitored_products.image_url),
                updated_at  = now();

            -- snapshot diário (idempotente por UNIQUE(item_id, snapshot_date))
            INSERT INTO product_daily_snapshots
                (item_id, snapshot_date, price, stock, sold_30_days,
                 historical_sold, rating_star, rating_count)
            VALUES (
                _ssp_num(item, 'itemid')::BIGINT,
                CURRENT_DATE,
                _ssp_num(item, 'price'),
                _ssp_num(item, 'stock')::INT,
                _ssp_num(item, 'sold_30_days')::INT,
                _ssp_num(item, 'historical_sold')::BIGINT,
                _ssp_num(item, 'rating_star'),
                _ssp_num(item, 'rating_count')::INT
            )
            ON CONFLICT (item_id, snapshot_date) DO UPDATE SET
                price           = COALESCE(NULLIF(EXCLUDED.price, 0), product_daily_snapshots.price, EXCLUDED.price),
                stock           = COALESCE(EXCLUDED.stock, product_daily_snapshots.stock),
                sold_30_days    = COALESCE(EXCLUDED.sold_30_days, product_daily_snapshots.sold_30_days),
                historical_sold = COALESCE(NULLIF(EXCLUDED.historical_sold, 0), product_daily_snapshots.historical_sold, EXCLUDED.historical_sold),
                rating_star     = COALESCE(EXCLUDED.rating_star, product_daily_snapshots.rating_star),
                rating_count    = COALESCE(EXCLUDED.rating_count, product_daily_snapshots.rating_count);

            -- modelos/SKUs
            IF jsonb_typeof(item -> 'models') = 'array' THEN
                FOR model IN SELECT * FROM jsonb_array_elements(item -> 'models') LOOP
                    IF _ssp_num(model, 'modelid') IS NULL THEN
                        CONTINUE;
                    END IF;
                    INSERT INTO product_sku_models
                        (model_id, item_id, sku_name, price, stock, updated_at)
                    VALUES (
                        _ssp_num(model, 'modelid')::BIGINT,
                        _ssp_num(item, 'itemid')::BIGINT,
                        COALESCE(model ->> 'name', model ->> 'model_name'),
                        _ssp_num(model, 'price'),
                        _ssp_num(model, 'stock')::INT,
                        now()
                    )
                    ON CONFLICT (model_id) DO UPDATE SET
                        sku_name   = COALESCE(EXCLUDED.sku_name, product_sku_models.sku_name),
                        price      = COALESCE(NULLIF(EXCLUDED.price, 0), product_sku_models.price, EXCLUDED.price),
                        stock      = COALESCE(EXCLUDED.stock, product_sku_models.stock),
                        updated_at = now();
                    n_item_models := n_item_models + 1;
                END LOOP;
            END IF;
        EXCEPTION WHEN OTHERS THEN
            -- item malformado não pode derrubar os outros N-1 do lote
            RAISE WARNING 'ingest_shopee_batch: item % ignorado: %',
                          item ->> 'itemid', SQLERRM;
            CONTINUE;
        END;

        n_products := n_products + 1;
        n_snapshots := n_snapshots + 1;
        n_models := n_models + n_item_models;
    END LOOP;

    RETURN jsonb_build_object(
        'products_upserted', n_products,
        'snapshots_upserted', n_snapshots,
        'models_upserted', n_models
    );
END;
$$;
END;
$migration$;

CREATE OR REPLACE FUNCTION public.ingest_shopee_batch(payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
    -- PostgREST usa SET LOCAL ROLE; current_user aqui é o dono da função.
    IF COALESCE(NULLIF(current_setting('role', true), 'none'), session_user::text) = 'authenticated'
       AND NOT COALESCE(ssp_private.writer_name() IN ('forge', 'extension'), false) THEN
        RAISE insufficient_privilege USING MESSAGE = 'Identidade sem acesso à ingestão';
    END IF;
    RETURN ssp_private.ingest_shopee_batch(payload);
END;
$$;

COMMIT;
