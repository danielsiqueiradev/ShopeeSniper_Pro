-- Rodar em PostgreSQL 15+ descartável após a 015, com os grants anon
-- preexistentes (no Postgres puro, conceder os grants do Supabase antes).
\set ON_ERROR_STOP on
BEGIN;

DO $$
DECLARE
    writer TEXT;
    sample_id BIGINT := 990000001;
BEGIN
    IF NOT EXISTS (
        SELECT FROM pg_proc p
        CROSS JOIN LATERAL aclexplode(p.proacl) acl
        WHERE p.oid = 'public.ingest_shopee_batch(jsonb)'::regprocedure
          AND acl.grantee = 'authenticated'::regrole
          AND acl.privilege_type = 'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Grant EXECUTE explícito para authenticated ausente';
    END IF;

    FOREACH writer IN ARRAY ARRAY['anon', 'authenticated'] LOOP
        EXECUTE format('SET LOCAL ROLE %I', writer);

        IF (public.ingest_shopee_batch(jsonb_build_object('items',
            jsonb_build_array(jsonb_build_object('itemid', sample_id, 'price', 1000000))
        )) ->> 'snapshots_upserted')::INTEGER IS DISTINCT FROM 1 THEN
            RAISE EXCEPTION '% não gravou snapshot via RPC', writer;
        END IF;

        INSERT INTO public.tracked_items (item_id, name) VALUES (sample_id, 'Teste');
        INSERT INTO public.tracked_items (item_id, name) VALUES (sample_id, 'Atualizado')
            ON CONFLICT (item_id) DO UPDATE SET name = EXCLUDED.name;
        DELETE FROM public.tracked_items WHERE item_id = sample_id AND name = 'Atualizado';
        IF NOT FOUND THEN
            RAISE EXCEPTION '% não atualizou/removeu item trackado', writer;
        END IF;

        INSERT INTO public.item_costs (item_id, unit_cost) VALUES (sample_id, 10);
        INSERT INTO public.item_costs (item_id, unit_cost) VALUES (sample_id, 20)
            ON CONFLICT (item_id) DO UPDATE SET unit_cost = EXCLUDED.unit_cost;
        DELETE FROM public.item_costs WHERE item_id = sample_id AND unit_cost = 20;
        IF NOT FOUND THEN
            RAISE EXCEPTION '% não atualizou/removeu custo', writer;
        END IF;

        INSERT INTO public.bot_reports (bot, conteudo) VALUES ('forge', writer);
        IF NOT EXISTS (SELECT FROM public.bot_reports WHERE bot = 'forge' AND conteudo = writer) THEN
            RAISE EXCEPTION '% não publicou/leu relatório', writer;
        END IF;

        BEGIN
            UPDATE public.bot_reports SET conteudo = 'indevido' WHERE conteudo = writer;
            IF FOUND THEN
                RAISE EXCEPTION '% conseguiu editar relatório', writer;
            END IF;
        EXCEPTION WHEN insufficient_privilege THEN NULL;
        END;

        RESET ROLE;
        sample_id := sample_id + 1;
    END LOOP;
END $$;

ROLLBACK;
\echo 'Authenticated writer smoke test passed (anon and authenticated: RPC, tracker, costs, append-only reports)'
