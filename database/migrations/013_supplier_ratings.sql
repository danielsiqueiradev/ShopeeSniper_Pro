-- ============================================================================
-- Migration 013 — cadastro e ranking de fornecedores por compra avaliada
-- ============================================================================

CREATE TABLE IF NOT EXISTS suppliers (
    id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name        TEXT NOT NULL UNIQUE CHECK (btrim(name) <> ''),
    website_url TEXT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS supplier_purchase_ratings (
    id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    supplier_id     BIGINT NOT NULL REFERENCES suppliers(id),
    purchase_ref    TEXT NOT NULL CHECK (btrim(purchase_ref) <> ''),
    purchased_on    DATE NOT NULL,
    price_rating    SMALLINT NOT NULL CHECK (price_rating BETWEEN 1 AND 5),
    service_rating  SMALLINT NOT NULL CHECK (service_rating BETWEEN 1 AND 5),
    delivery_rating SMALLINT NOT NULL CHECK (delivery_rating BETWEEN 1 AND 5),
    overall_rating  SMALLINT NOT NULL CHECK (overall_rating BETWEEN 1 AND 5),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (supplier_id, purchase_ref)
);

ALTER TABLE suppliers ENABLE ROW LEVEL SECURITY;
ALTER TABLE supplier_purchase_ratings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS read_all ON suppliers;
CREATE POLICY read_all ON suppliers FOR SELECT USING (true);

DROP POLICY IF EXISTS read_all ON supplier_purchase_ratings;
CREATE POLICY read_all ON supplier_purchase_ratings FOR SELECT USING (true);

DROP POLICY IF EXISTS insert_all ON supplier_purchase_ratings;
CREATE POLICY insert_all ON supplier_purchase_ratings FOR INSERT WITH CHECK (true);

CREATE OR REPLACE VIEW vw_supplier_ratings WITH (security_invoker = true) AS
WITH scores AS (
    SELECT s.id AS supplier_id,
           s.name,
           s.website_url,
           COUNT(r.id) AS purchase_count,
           AVG(r.price_rating) AS avg_price_rating,
           AVG(r.service_rating) AS avg_service_rating,
           AVG(r.delivery_rating) AS avg_delivery_rating,
           AVG(r.overall_rating) AS avg_overall_rating
    FROM suppliers s
    LEFT JOIN supplier_purchase_ratings r ON r.supplier_id = s.id
    GROUP BY s.id
)
SELECT scores.*,
       CASE WHEN purchase_count > 0 THEN
           DENSE_RANK() OVER (ORDER BY avg_overall_rating DESC NULLS LAST, purchase_count DESC)
       END AS overall_rank
FROM scores;

GRANT SELECT ON suppliers, supplier_purchase_ratings, vw_supplier_ratings TO anon, authenticated;
GRANT INSERT ON supplier_purchase_ratings TO anon, authenticated;

-- Fornecedores cotados pelo time.
INSERT INTO suppliers (name, website_url) VALUES
    ('Utimix', NULL),
    ('Mega Toys', NULL),
    ('Avião Branco', NULL),
    ('Qtag', NULL),
    ('Squishy Oficial', NULL),
    ('Lírios', NULL),
    ('Vivaldi', NULL),
    ('Nipo Center', NULL),
    ('Atacadista Max', NULL)
ON CONFLICT (name) DO NOTHING;

-- LISTA ATUALIZADA.pdf (Drive): nomes e sites, sem contatos ou notas.
INSERT INTO suppliers (name, website_url) VALUES
    ('Modenuti', 'https://www.modenuti.com.br/'),
    ('ISSAM Distribuidora', 'https://b2b.issam.com.br/'),
    ('Fortal Import', 'https://fortalimport.com.br/'),
    ('Nix House', 'https://nixhouse.com.br/'),
    ('BCL Distribuidora', 'https://distribuidora.bclatacado.com.br/'),
    ('Casa Cristalina', 'https://casacristalina.com.br/'),
    ('Mimo Style', 'https://www.mimostyle.com.br/'),
    ('Lyor / Rojemac', 'https://lyor.com.br/'),
    ('São Paulo do Lojista', 'https://www.saopaulodolojista.com.br/'),
    ('Fernet', 'https://www.fernet.com.br/'),
    ('Sanremo', 'https://www.sanremo.com.br/'),
    ('Nitron', 'https://www.nitron.com.br/'),
    ('Arthi', 'https://arthi.com.br/'),
    ('Plasútil', 'https://www.plasutil.com.br/'),
    ('Jaguar Plásticos', 'https://www.jaguarutilidades.com.br/'),
    ('Start Química', 'https://www.startquimica.com.br/'),
    ('Bettanin', 'https://www.bettanin.com.br/'),
    ('Bralimpia', 'https://bralimpia.com.br/'),
    ('Nobre Cestas', 'https://cestanobre.com.br/'),
    ('Máximo Clean', 'https://www.maximocleandistribuidora.com.br/'),
    ('Distribuidora Best Pet', 'https://www.distribuidorabestpet.com.br/'),
    ('ComfortPet Distribuidora', 'https://www.comfortpetdistribuidora.com.br/'),
    ('CEC Pet', 'https://www.cecpet.com.br/'),
    ('Chalesco', 'https://chalesco.com.br/'),
    ('Vetagro Pet', 'https://www.vetagropet.com.br/'),
    ('Arosul Bike', 'https://www.arosulbike.com.br/'),
    ('Juninho BikeShop Distribuidora', 'https://jrbikeshop.com.br/'),
    ('Sorobike', 'https://sorobike.com/'),
    ('RPA Bike Atacado', 'https://rpabike.com.br/'),
    ('PPL Distribuidora', 'https://www.ppl.com.br/'),
    ('Pellegrino', 'https://www.pellegrino.com.br/'),
    ('Fortbras', 'https://fortbras.com.br/'),
    ('Atacarejo União', 'https://atacarejouniao.com.br/'),
    ('Distribuidora Luma', 'https://distribuidoraluma.com.br/'),
    ('Grupo OVD', 'https://www.ovd.com.br/'),
    ('Ferramentas Gerais', 'https://www.fg.com.br/'),
    ('Ferramentas Kennedy', 'https://www.ferramentaskennedy.com.br/'),
    ('Dutra Máquinas', 'https://www.dutramaquinas.com.br/'),
    ('Palácio das Ferramentas', 'https://www.palacio.com.br/'),
    ('Sonepar Brasil', 'https://www.sonepar.com.br/'),
    ('Dimensional', 'https://www.dimensional.com.br/'),
    ('Reymaster', 'https://www.reymaster.com.br/'),
    ('Grupo Eletro Força', 'https://grupoeletroforca.com.br/'),
    ('Distribuidora Leonelo', 'https://distribuidoraleonelo.com.br/'),
    ('IT Blue', 'https://www.itblue.com.br/'),
    ('MellSupply', 'https://mellsupply.com.br/'),
    ('Hayamax', 'https://www.hayamax.com.br/'),
    ('Gazin Atacado', 'https://www.gazin.com.br/'),
    ('Allied Brasil', 'https://www.alliedbrasil.com.br/'),
    ('Innovo Importadora', 'https://www.innovoimportadora.com.br/'),
    ('SPKids Distribuidora', 'https://spkidsdistribuidora.com.br/'),
    ('Shiny Toys', 'https://shinytoys.com.br/'),
    ('Star Distribuidora', 'https://distribuidorastar.com.br/'),
    ('Intacta Imports', 'https://intactaimportsatacado.com.br/'),
    ('Incomfral', 'https://go.incomfral.com.br/'),
    ('Buba', 'https://bubababy.com.br/'),
    ('Burigotto', 'https://www.burigotto.com/'),
    ('Galzerano', 'https://galzerano.com.br/'),
    ('Emilio Atacado', 'https://www.emilio.com.br/'),
    ('G.A Brasil Cosméticos', 'https://www.gabrasilcosmeticos.com.br/'),
    ('Virtual Make', 'https://www.virtualmake.com.br/'),
    ('Distribuidora JCF', 'https://www.distribuidorajcf.com.br/'),
    ('Atacadão da Make', 'https://atacadaodamake.com.br/'),
    ('Revenda de Cosméticos', 'https://www.revendadecosmeticos.com.br/'),
    ('Papelera Atacado', 'https://www.atacadopapelera.com.br/'),
    ('Leonora B2B', 'https://www.leonorab2b.com.br/'),
    ('Jandaia B2B', 'https://jandaia.com/b2b'),
    ('Atacado Mabel', 'https://www.atacadomabel.com.br/'),
    ('Dello', 'https://dello.com.br/')
ON CONFLICT (name) DO NOTHING;
