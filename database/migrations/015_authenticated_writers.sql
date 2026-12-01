-- Separa as políticas de transição por role sem desligar a escrita anon.
BEGIN;

ALTER POLICY write_all ON public.tracked_items TO anon;
ALTER POLICY write_all ON public.item_costs TO anon;
ALTER POLICY insert_all ON public.bot_reports TO anon;

DROP POLICY IF EXISTS write_authenticated ON public.tracked_items;
CREATE POLICY write_authenticated ON public.tracked_items
    FOR ALL TO authenticated USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS write_authenticated ON public.item_costs;
CREATE POLICY write_authenticated ON public.item_costs
    FOR ALL TO authenticated USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS insert_authenticated ON public.bot_reports;
CREATE POLICY insert_authenticated ON public.bot_reports
    FOR INSERT TO authenticated WITH CHECK (true);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.tracked_items, public.item_costs TO authenticated;
GRANT SELECT, INSERT ON public.bot_reports TO authenticated;
GRANT EXECUTE ON FUNCTION public.ingest_shopee_batch(jsonb) TO authenticated;

COMMIT;
