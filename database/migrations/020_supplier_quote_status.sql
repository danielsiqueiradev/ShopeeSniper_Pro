BEGIN;

ALTER TABLE public.supplier_quotes
    ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'cotando'
        CHECK (status IN ('observando', 'cotando', 'teste', 'escalando', 'cortado')),
    ADD COLUMN IF NOT EXISTS unit_price NUMERIC(12,2)
        CHECK (unit_price BETWEEN 0 AND 9999999999.99);

DROP POLICY IF EXISTS update_status_anon ON public.supplier_quotes;
CREATE POLICY update_status_anon ON public.supplier_quotes
    FOR UPDATE TO anon USING (true) WITH CHECK (true);

GRANT UPDATE (status, unit_price) ON public.supplier_quotes TO anon;

COMMIT;
