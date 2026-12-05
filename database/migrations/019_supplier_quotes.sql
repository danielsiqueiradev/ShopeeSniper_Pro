BEGIN;

CREATE TABLE IF NOT EXISTS public.supplier_quotes (
    id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    product_name  TEXT CHECK (btrim(product_name) <> ''),
    supplier_name TEXT NOT NULL CHECK (btrim(supplier_name) <> ''),
    channel       TEXT CHECK (channel IN ('WhatsApp', 'E-mail')),
    notes         TEXT,
    UNIQUE NULLS NOT DISTINCT (product_name, supplier_name)
);

ALTER TABLE public.supplier_quotes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS read_all ON public.supplier_quotes;
CREATE POLICY read_all ON public.supplier_quotes FOR SELECT TO anon, authenticated USING (true);

REVOKE ALL ON public.supplier_quotes FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.supplier_quotes TO anon, authenticated;

INSERT INTO public.supplier_quotes (product_name, supplier_name, channel, notes) VALUES
    ('Squishy Taba glitter e fada', 'Innovo', 'WhatsApp', NULL),
    ('Squishy Taba glitter e fada', 'SPKids', 'WhatsApp', NULL),
    ('Squishy Taba glitter e fada', 'Shiny', 'WhatsApp', NULL),
    ('Squishy Taba glitter e fada', 'Star', 'WhatsApp', NULL),
    ('Squishy Taba glitter e fada', 'Intacta', 'WhatsApp', NULL),
    ('Squishy Taba glitter e fada', 'Issam', 'WhatsApp', NULL),
    ('Squishy Taba glitter e fada', 'BCL', 'WhatsApp', NULL),
    ('Squishy Taba glitter e fada', 'Avião Branco', 'WhatsApp', NULL),
    ('Squishy Taba glitter e fada', 'Utimix', 'E-mail', NULL),
    ('Squishy Taba glitter e fada', 'Mega Toys', 'E-mail', 'Kit de 5 unidades; frete solicitado para 2, 5 e 10 kits.'),
    ('Jogo de lençol de berço', 'Emílio Atacado', 'WhatsApp', NULL),
    ('Jogo de lençol de berço', 'Incomfral', 'WhatsApp', NULL),
    ('Helicóptero KK-1267', 'Innovo', NULL, 'Fornecedor informou reposição só em 2027.'),
    (NULL, 'DM Toys', 'E-mail', 'Catálogo e preços solicitados.'),
    (NULL, 'Posto 13', 'E-mail', 'Catálogo e preços solicitados.'),
    (NULL, 'Saara Niterói', 'E-mail', 'Catálogo e preços solicitados.')
ON CONFLICT (product_name, supplier_name) DO NOTHING;

COMMIT;
