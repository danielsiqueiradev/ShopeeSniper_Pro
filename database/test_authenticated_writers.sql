-- PostgreSQL 15+ descartável com as migrations, auth.uid(), auth.users e roles Supabase.
\set ON_ERROR_STOP on
BEGIN;

INSERT INTO auth.users (id, email)
SELECT md5(name)::uuid, name || '@example.com'
FROM unnest(ARRAY['liz','hunter','trader','forge','herald','extension','unmapped']) name;

INSERT INTO ssp_private.writers (writer_name, user_id)
SELECT split_part(email, '@', 1), id FROM auth.users
WHERE email IN ('liz@example.com', 'hunter@example.com', 'trader@example.com',
                'forge@example.com', 'herald@example.com', 'extension@example.com');

INSERT INTO public.monitored_products (item_id)
SELECT id FROM generate_series(990000001, 990000019) id;
INSERT INTO public.tracked_items (item_id, name)
SELECT id, 'original' FROM generate_series(990000001, 990000009) id;
INSERT INTO public.item_costs (item_id, unit_cost)
SELECT id, 1 FROM generate_series(990000001, 990000009) id;

SET LOCAL SESSION AUTHORIZATION authenticator;

DO $$
DECLARE
    writer TEXT;
    actor TEXT;
    sample_id BIGINT := 990000000;
    can_track BOOLEAN;
    can_cost BOOLEAN;
    can_report BOOLEAN;
    can_ingest BOOLEAN;
BEGIN
    FOREACH writer IN ARRAY ARRAY['anon','liz','hunter','trader','forge','herald','extension','unmapped','no-uid'] LOOP
        sample_id := sample_id + 1;
        IF writer = 'anon' THEN
            SET LOCAL ROLE anon;
        ELSE
            SET LOCAL ROLE authenticated;
        END IF;
        PERFORM set_config('request.jwt.claims', jsonb_build_object(
            'role', current_user,
            'sub', CASE WHEN writer NOT IN ('anon', 'no-uid') THEN md5(writer)::uuid END,
            'user_metadata', jsonb_build_object('writer', 'forge')
        )::text, true);

        can_track := writer IN ('anon', 'hunter', 'extension');
        can_cost := writer IN ('anon', 'trader');
        can_report := writer IN ('anon', 'liz', 'hunter', 'trader', 'forge', 'herald');
        can_ingest := writer IN ('anon', 'forge', 'extension');

        BEGIN
            INSERT INTO public.tracked_items (item_id, name) VALUES (sample_id + 10, 'novo');
            IF NOT can_track THEN RAISE EXCEPTION '% pôde inserir item trackado', writer; END IF;
        EXCEPTION WHEN insufficient_privilege THEN IF can_track THEN RAISE; END IF;
        END;
        BEGIN
            INSERT INTO public.tracked_items (item_id, name) VALUES (sample_id, 'alterado')
                ON CONFLICT (item_id) DO UPDATE SET name = EXCLUDED.name;
            IF NOT can_track THEN RAISE EXCEPTION '% pôde atualizar item trackado via upsert', writer; END IF;
        EXCEPTION WHEN insufficient_privilege THEN IF can_track THEN RAISE; END IF;
        END;
        UPDATE public.tracked_items SET name = 'patch' WHERE item_id = sample_id;
        IF FOUND <> can_track THEN RAISE EXCEPTION 'Update direto no tracker incorreto para %', writer; END IF;
        DELETE FROM public.tracked_items WHERE item_id = sample_id;
        IF FOUND <> (writer IN ('anon', 'extension')) THEN
            RAISE EXCEPTION 'Delete no tracker incorreto para %', writer;
        END IF;

        BEGIN
            INSERT INTO public.item_costs (item_id, unit_cost) VALUES (sample_id + 10, 10);
            IF NOT can_cost THEN RAISE EXCEPTION '% pôde inserir custo', writer; END IF;
        EXCEPTION WHEN insufficient_privilege THEN IF can_cost THEN RAISE; END IF;
        END;
        BEGIN
            INSERT INTO public.item_costs (item_id, unit_cost) VALUES (sample_id, 20)
                ON CONFLICT (item_id) DO UPDATE SET unit_cost = EXCLUDED.unit_cost;
            IF NOT can_cost THEN RAISE EXCEPTION '% pôde atualizar custo via upsert', writer; END IF;
        EXCEPTION WHEN insufficient_privilege THEN IF can_cost THEN RAISE; END IF;
        END;
        UPDATE public.item_costs SET unit_cost = 30 WHERE item_id = sample_id;
        IF FOUND <> can_cost THEN RAISE EXCEPTION 'Update direto de custo incorreto para %', writer; END IF;
        DELETE FROM public.item_costs WHERE item_id = sample_id;
        IF FOUND <> (writer = 'anon') THEN RAISE EXCEPTION 'Delete de custo incorreto para %', writer; END IF;

        BEGIN
            INSERT INTO public.bot_reports (bot, conteudo) VALUES (writer, 'report de ' || writer);
            IF NOT can_report THEN RAISE EXCEPTION '% pôde inserir relatório', writer; END IF;
            IF NOT EXISTS (SELECT FROM public.bot_reports WHERE bot = writer) THEN
                RAISE EXCEPTION '% não leu relatório', writer;
            END IF;
        EXCEPTION WHEN insufficient_privilege THEN IF can_report THEN RAISE; END IF;
        END;
        UPDATE public.bot_reports SET conteudo = 'alterado' WHERE bot = writer;
        IF FOUND THEN RAISE EXCEPTION '% alterou relatório existente', writer; END IF;
        DELETE FROM public.bot_reports WHERE bot = writer;
        IF FOUND THEN RAISE EXCEPTION '% apagou relatório existente', writer; END IF;

        BEGIN
            INSERT INTO public.bot_reports (bot, tipo, conteudo) VALUES (writer, 'task', 'tarefa');
            IF writer NOT IN ('anon', 'liz') THEN RAISE EXCEPTION '% publicou tarefa', writer; END IF;
        EXCEPTION WHEN insufficient_privilege THEN IF writer IN ('anon', 'liz') THEN RAISE; END IF;
        END;
        actor := CASE WHEN writer = 'liz' THEN 'forge' ELSE 'liz' END;
        BEGIN
            INSERT INTO public.bot_reports (bot, conteudo) VALUES (actor, 'outro autor');
            IF writer <> 'anon' THEN RAISE EXCEPTION '% publicou como %', writer, actor; END IF;
        EXCEPTION WHEN insufficient_privilege THEN IF writer = 'anon' THEN RAISE; END IF;
        END;

        BEGIN
            IF (public.ingest_shopee_batch(jsonb_build_object('items',
                jsonb_build_array(jsonb_build_object(
                    'itemid', sample_id, 'price', 1000000, 'sold_30_days_floor', 1000))
            )) ->> 'snapshots_upserted')::INTEGER IS DISTINCT FROM 1 THEN
                RAISE EXCEPTION '% não gravou snapshot via RPC', writer;
            END IF;
            IF NOT can_ingest THEN RAISE EXCEPTION '% pôde chamar o RPC', writer; END IF;
            IF NOT EXISTS (SELECT 1 FROM public.product_daily_snapshots
                WHERE item_id = sample_id AND snapshot_date = CURRENT_DATE
                    AND sold_30_days_floor = 1000 AND sold_30_days IS NULL) THEN
                RAISE EXCEPTION '% não gravou o piso separado do valor exato', writer;
            END IF;
            PERFORM public.ingest_shopee_batch(jsonb_build_object('items',
                jsonb_build_array(jsonb_build_object('itemid', sample_id))));
            IF NOT EXISTS (SELECT 1 FROM public.product_daily_snapshots
                WHERE item_id = sample_id AND snapshot_date = CURRENT_DATE
                    AND sold_30_days_floor = 1000 AND sold_30_days IS NULL) THEN
                RAISE EXCEPTION '% apagou o piso em captura parcial', writer;
            END IF;
            PERFORM public.ingest_shopee_batch(jsonb_build_object('items',
                jsonb_build_array(jsonb_build_object(
                    'itemid', sample_id, 'sold_30_days', 224, 'sold_30_days_floor', 500))));
            PERFORM public.ingest_shopee_batch(jsonb_build_object('items',
                jsonb_build_array(jsonb_build_object('itemid', sample_id, 'sold_30_days_floor', 500))));
            IF NOT EXISTS (SELECT 1 FROM public.product_daily_snapshots
                WHERE item_id = sample_id AND snapshot_date = CURRENT_DATE
                    AND sold_30_days_floor IS NULL AND sold_30_days = 224) THEN
                RAISE EXCEPTION '% guardou piso junto do valor exato', writer;
            END IF;
        EXCEPTION WHEN insufficient_privilege THEN IF can_ingest THEN RAISE; END IF;
        END;
        BEGIN
            PERFORM ssp_private.ingest_shopee_batch('{}');
            RAISE EXCEPTION '% acessou o RPC privado', writer;
        EXCEPTION WHEN insufficient_privilege THEN NULL;
        END;
        BEGIN
            UPDATE ssp_private.writers SET user_id = md5('unmapped')::uuid WHERE writer_name = 'liz';
            RAISE EXCEPTION '% pôde alterar o vínculo privado', writer;
        EXCEPTION WHEN insufficient_privilege THEN NULL;
        END;

        RESET ROLE;
        RAISE NOTICE 'Writer access verified: %', writer;
    END LOOP;
END $$;

SET LOCAL ROLE service_role;
SELECT public.ingest_shopee_batch('{"items":[]}');
RESET SESSION AUTHORIZATION;

DO $$
BEGIN
    BEGIN
        INSERT INTO public.product_daily_snapshots (item_id, sold_30_days_floor)
        VALUES (990000019, -1);
        RAISE EXCEPTION 'Piso negativo aceito';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
END $$;

ROLLBACK;
\echo 'Authenticated writer smoke test passed (identity gate, monthly floor, anon and service role)'

\ir migrations/017_fix_private_ingest_batch.sql

BEGIN;
SET LOCAL ROLE anon;

DO $$
BEGIN
    PERFORM public.ingest_shopee_batch('{"items":[{"itemid":990000019,"sold_30_days_floor":1000}]}');
    IF NOT EXISTS (SELECT FROM public.product_daily_snapshots
                   WHERE item_id = 990000019 AND snapshot_date = CURRENT_DATE
                     AND sold_30_days_floor = 1000 AND sold_30_days IS NULL) THEN
        RAISE EXCEPTION 'Replay da migration 017 removeu a ingestão de pisos mensais da 018';
    END IF;

    PERFORM public.ingest_shopee_batch('{"items":[{"itemid":990000019,"sold_30_days":1050}]}');
    IF NOT EXISTS (SELECT FROM public.product_daily_snapshots
                   WHERE item_id = 990000019 AND snapshot_date = CURRENT_DATE
                     AND sold_30_days_floor IS NULL AND sold_30_days = 1050) THEN
        RAISE EXCEPTION 'Replay da migration 017 removeu a substituição do piso pela contagem exata';
    END IF;
END $$;

ROLLBACK;
\echo 'Migration 017 replay preserves migration 018 monthly floors'
