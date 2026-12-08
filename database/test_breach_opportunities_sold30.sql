-- PostgreSQL 15+ descartável com todas as migrations até 021.
\set ON_ERROR_STOP on
BEGIN;

INSERT INTO public.competitor_shops (shop_id, shop_name, rating_star, response_rate)
VALUES (9901, 'Loja Teste', 4.5, 65);

INSERT INTO public.monitored_products (item_id, shop_id, name, ctime)
VALUES
    (990001, 9901, 'Item com sold_30_days anterior e snapshot atual nulo', extract(epoch from now() - interval '60 days')::bigint),
    (990002, 9901, 'Item com zero medido no snapshot atual',              extract(epoch from now() - interval '60 days')::bigint),
    (990003, 9901, 'Item sempre nulo em sold_30_days',                    extract(epoch from now() - interval '60 days')::bigint),
    (990004, 9901, 'Item com dois valores não nulos',                     extract(epoch from now() - interval '60 days')::bigint),
    (990005, 9901, 'Item que passou a ter piso 1000+ mais recente',       extract(epoch from now() - interval '60 days')::bigint);

INSERT INTO public.product_daily_snapshots (item_id, snapshot_date, price, stock, sold_30_days, sold_30_days_floor, historical_sold, rating_star)
VALUES
    -- 990001: tinha sold_30_days=120 ontem, hoje entrou com sold_30_days=NULL e preço/rating novos
    (990001, CURRENT_DATE - 1, 50.00, 10, 120, NULL, 500, 4.70),
    (990001, CURRENT_DATE,     55.00, NULL, NULL, NULL, 510, 4.40),
    -- 990002: tinha sold_30_days=120 ontem, hoje mediu 0 explícito -> deve sair da view
    (990002, CURRENT_DATE - 1, 50.00, 10, 120, NULL, 500, 4.40),
    (990002, CURRENT_DATE,     50.00, 10,   0, NULL, 500, 4.40),
    -- 990003: nunca teve sold_30_days -> deve ficar fora da view
    (990003, CURRENT_DATE - 1, 50.00, 10, NULL, NULL, 100, 4.40),
    (990003, CURRENT_DATE,     50.00, 10, NULL, NULL, 105, 4.40),
    -- 990004: tinha 120 há 2 dias, 80 ontem, NULL hoje -> deve usar 80
    (990004, CURRENT_DATE - 2, 50.00, 10, 120, NULL, 400, 4.50),
    (990004, CURRENT_DATE - 1, 50.00, 10,  80, NULL, 420, 4.50),
    (990004, CURRENT_DATE,     60.00, 15, NULL, NULL, 430, 4.50),
    -- 990005: tinha 150 há 2 dias, ontem entrou com piso 1000+ (sold_30_days=NULL) -> não pode reutilizar 150
    (990005, CURRENT_DATE - 2, 50.00, 10, 150, NULL, 400, 4.40),
    (990005, CURRENT_DATE - 1, 50.00, 10, NULL, 1000, 1500, 4.40),
    (990005, CURRENT_DATE,     50.00, 10, NULL, NULL, 1520, 4.40);

DO $$
DECLARE
    r RECORD;
BEGIN
    SELECT * INTO r FROM public.vw_breach_opportunities WHERE item_id = 990001;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Item 990001 sumiu da view após snapshot nulo';
    END IF;
    IF r.snapshot_date <> CURRENT_DATE OR r.price <> 55.00 OR r.product_rating <> 4.40
       OR r.sold_30_days <> 120 OR r.receita_30d <> 6600.00 OR r.sinal <> 'OPORTUNIDADE' THEN
        RAISE EXCEPTION 'Item 990001 inesperado: %', row_to_json(r);
    END IF;

    IF EXISTS (SELECT 1 FROM public.vw_breach_opportunities WHERE item_id = 990002) THEN
        RAISE EXCEPTION 'Item 990002 com zero medido não foi excluído da view';
    END IF;

    IF EXISTS (SELECT 1 FROM public.vw_breach_opportunities WHERE item_id = 990003) THEN
        RAISE EXCEPTION 'Item 990003 sem sold_30_days apareceu na view';
    END IF;

    SELECT * INTO r FROM public.vw_breach_opportunities WHERE item_id = 990004;
    IF NOT FOUND OR r.sold_30_days <> 80 OR r.price <> 60.00 OR r.receita_30d <> 4800.00 THEN
        RAISE EXCEPTION 'Item 990004 deveria usar último sold_30_days não nulo (80): %', row_to_json(r);
    END IF;

    IF EXISTS (SELECT 1 FROM public.vw_breach_opportunities WHERE item_id = 990005) THEN
        RAISE EXCEPTION 'Item 990005 com piso mais recente reutilizou sold_30_days antigo';
    END IF;
END $$;

ROLLBACK;
\echo 'vw_breach_opportunities latest non-null sold_30_days test passed'
