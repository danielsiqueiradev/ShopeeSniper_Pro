-- Identidades de escrita provisionadas separadamente (ops/authenticated-writes.md).
BEGIN;

CREATE SCHEMA IF NOT EXISTS ssp_private;
REVOKE ALL ON SCHEMA ssp_private FROM PUBLIC;
GRANT USAGE ON SCHEMA ssp_private TO authenticated;

CREATE TABLE IF NOT EXISTS ssp_private.writers (
    writer_name TEXT PRIMARY KEY CHECK (writer_name IN ('liz', 'hunter', 'trader', 'forge', 'herald', 'extension')),
    user_id UUID NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE
);
REVOKE ALL ON ssp_private.writers FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION ssp_private.writer_name()
RETURNS TEXT
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
    SELECT w.writer_name FROM ssp_private.writers w WHERE w.user_id = auth.uid()
$$;
REVOKE ALL ON FUNCTION ssp_private.writer_name() FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION ssp_private.writer_name() TO authenticated;

ALTER POLICY write_all ON public.tracked_items TO anon;
ALTER POLICY write_all ON public.item_costs TO anon;
ALTER POLICY insert_all ON public.bot_reports TO anon;

DROP POLICY IF EXISTS insert_authenticated ON public.tracked_items;
CREATE POLICY insert_authenticated ON public.tracked_items
    FOR INSERT TO authenticated WITH CHECK ((SELECT ssp_private.writer_name()) IN ('hunter', 'extension'));

DROP POLICY IF EXISTS update_authenticated ON public.tracked_items;
CREATE POLICY update_authenticated ON public.tracked_items
    FOR UPDATE TO authenticated
    USING ((SELECT ssp_private.writer_name()) IN ('hunter', 'extension'))
    WITH CHECK ((SELECT ssp_private.writer_name()) IN ('hunter', 'extension'));

DROP POLICY IF EXISTS delete_authenticated ON public.tracked_items;
CREATE POLICY delete_authenticated ON public.tracked_items
    FOR DELETE TO authenticated USING ((SELECT ssp_private.writer_name()) = 'extension');

DROP POLICY IF EXISTS insert_authenticated ON public.item_costs;
CREATE POLICY insert_authenticated ON public.item_costs
    FOR INSERT TO authenticated WITH CHECK ((SELECT ssp_private.writer_name()) = 'trader');

DROP POLICY IF EXISTS update_authenticated ON public.item_costs;
CREATE POLICY update_authenticated ON public.item_costs
    FOR UPDATE TO authenticated
    USING ((SELECT ssp_private.writer_name()) = 'trader')
    WITH CHECK ((SELECT ssp_private.writer_name()) = 'trader');

DROP POLICY IF EXISTS insert_authenticated ON public.bot_reports;
CREATE POLICY insert_authenticated ON public.bot_reports
    FOR INSERT TO authenticated WITH CHECK (
        (SELECT ssp_private.writer_name()) IN ('liz', 'hunter', 'trader', 'forge', 'herald')
        AND bot = (SELECT ssp_private.writer_name())
        AND (tipo <> 'task' OR bot = 'liz')
    );

GRANT SELECT, INSERT, UPDATE, DELETE ON public.tracked_items TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.item_costs TO authenticated;
GRANT SELECT, INSERT ON public.bot_reports TO authenticated;

DO $$
BEGIN
    IF to_regprocedure('ssp_private.ingest_shopee_batch(jsonb)') IS NULL THEN
        ALTER FUNCTION public.ingest_shopee_batch(jsonb) SET SCHEMA ssp_private;
    END IF;
END $$;

REVOKE ALL ON FUNCTION ssp_private.ingest_shopee_batch(jsonb) FROM PUBLIC, anon, authenticated, service_role;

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

REVOKE ALL ON FUNCTION public.ingest_shopee_batch(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ingest_shopee_batch(jsonb) TO anon, authenticated, service_role;

COMMIT;
