BEGIN;

ALTER TABLE public.supplier_quotes
    ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'cotando'
        CHECK (status IN ('observando', 'cotando', 'teste', 'escalando', 'cortado'));

DROP POLICY IF EXISTS update_status_anon ON public.supplier_quotes;
CREATE POLICY update_status_anon ON public.supplier_quotes
    FOR UPDATE TO anon USING (true) WITH CHECK (true);

GRANT UPDATE (status) ON public.supplier_quotes TO anon;

COMMIT;
