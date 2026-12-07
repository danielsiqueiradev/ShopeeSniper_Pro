-- ============================================================================
-- Migration 021 — vw_breach_opportunities: preserva o último sold_30_days não nulo
--
-- Quando uma captura mais recente (ex.: varredura de PDPs) grava um snapshot
-- diário com price/rating atualizados mas sold_30_days = NULL, a view antiga
-- (migration 006) olhava só o último snapshot e descartava o item da view
-- (WHERE COALESCE(l.sold_30_days, 0) > 0).
--
-- Esta migration mantém snapshot_date, price, stock, historical_sold e
-- rating_star do último snapshot, mas usa COALESCE(l.sold_30_days, ls.sold_30_days)
-- onde ls é o último snapshot do item com sold_30_days IS NOT NULL.
-- Um zero medido (sold_30_days = 0) no último snapshot continua vencendo o
-- histórico anterior e exclui o item da view.
--
-- Idempotente: CREATE INDEX IF NOT EXISTS + CREATE OR REPLACE VIEW com as
-- mesmas colunas na mesma ordem da migration 006.
-- ============================================================================

BEGIN;

CREATE INDEX IF NOT EXISTS idx_snapshots_item_sold30_date
    ON public.product_daily_snapshots (item_id, snapshot_date DESC)
    WHERE sold_30_days IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_snapshots_item_sold30_floor_date
    ON public.product_daily_snapshots (item_id, snapshot_date DESC)
    WHERE sold_30_days_floor IS NOT NULL;

CREATE OR REPLACE VIEW public.vw_breach_opportunities AS
WITH latest AS (
    SELECT DISTINCT ON (item_id)
        item_id, snapshot_date, price, stock, sold_30_days, sold_30_days_floor,
        historical_sold, rating_star
    FROM public.product_daily_snapshots
    ORDER BY item_id, snapshot_date DESC
),
latest_sold AS (
    SELECT DISTINCT ON (item_id)
        item_id, snapshot_date, sold_30_days
    FROM public.product_daily_snapshots
    WHERE sold_30_days IS NOT NULL
    ORDER BY item_id, snapshot_date DESC
),
latest_floor AS (
    SELECT DISTINCT ON (item_id)
        item_id, snapshot_date, sold_30_days_floor
    FROM public.product_daily_snapshots
    WHERE sold_30_days_floor IS NOT NULL
    ORDER BY item_id, snapshot_date DESC
),
effective AS (
    SELECT
        l.item_id,
        l.snapshot_date,
        l.price,
        l.stock,
        CASE
            WHEN l.sold_30_days IS NOT NULL THEN l.sold_30_days
            WHEN lf.sold_30_days_floor IS NOT NULL
             AND (ls.snapshot_date IS NULL OR lf.snapshot_date >= ls.snapshot_date)
                THEN NULL
            ELSE ls.sold_30_days
        END AS sold_30_days,
        l.historical_sold,
        l.rating_star
    FROM latest l
    LEFT JOIN latest_sold ls ON ls.item_id = l.item_id
    LEFT JOIN latest_floor lf ON lf.item_id = l.item_id
),
velo AS (
    SELECT
        item_id,
        SUM(sales_on_date) FILTER (WHERE snapshot_date >= CURRENT_DATE - 7)  AS vendas_ultimos_7d,
        SUM(sales_on_date) FILTER (WHERE snapshot_date >= CURRENT_DATE - 30) AS vendas_ultimos_30d,
        COUNT(sales_on_date)                                                 AS dias_com_delta
    FROM public.vw_sales_by_date_velocity
    GROUP BY item_id
)
SELECT
    p.item_id,
    p.name,
    p.shop_id,
    s.shop_name,
    e.snapshot_date,
    e.price,
    e.sold_30_days,
    e.historical_sold,
    e.stock,
    e.rating_star                                                 AS product_rating,
    s.rating_star                                                 AS shop_rating,
    s.response_rate                                               AS chat_rate,
    s.follower_count,
    to_timestamp(p.ctime)                                         AS anuncio_criado_em,
    (CURRENT_DATE - to_timestamp(p.ctime)::date)                  AS anuncio_idade_dias,
    ROUND(COALESCE(e.sold_30_days, 0) * e.price, 2)               AS receita_30d,
    v.vendas_ultimos_7d,
    v.vendas_ultimos_30d,
    v.dias_com_delta,
    ROUND(e.price - public._ssp_fees(e.price), 2)                 AS lucro_unitario_bruto,
    ROUND(e.price - public._ssp_fees(e.price) - 0.2 * e.price, 2) AS cmv_teto_20pct,
    ROUND(
        LEAST(40, COALESCE(e.sold_30_days, 0) * e.price / 500.0)
        + LEAST(20, COALESCE(v.vendas_ultimos_7d, 0) / 3.5)
        + LEAST(20, GREATEST(0, (4.8 - COALESCE(e.rating_star, 5)) * 40))
        + LEAST(12, GREATEST(0, (4.8 - COALESCE(s.rating_star, 4.8)) * 100))
        + LEAST(8,  (100 - COALESCE(s.response_rate, 100)) / 15.0)
    , 1) AS opportunity_score,
    CASE
        WHEN COALESCE(e.sold_30_days, 0) BETWEEN 30 AND 300
         AND e.price BETWEEN 15 AND 120
         AND e.price - public._ssp_fees(e.price) > 5
         AND (COALESCE(e.rating_star, 5) < 4.6
              OR COALESCE(s.response_rate, 100) < 70
              OR COALESCE(s.rating_star, 5) < 4.7)
            THEN 'OPORTUNIDADE'
        WHEN COALESCE(e.sold_30_days, 0) BETWEEN 30 AND 300
         AND e.price BETWEEN 15 AND 120
         AND (COALESCE(e.rating_star, 5) < 4.8
              OR COALESCE(s.response_rate, 100) < 85
              OR COALESCE(s.rating_star, 5) < 4.8)
            THEN 'BOM SINAL'
        ELSE 'MONITOR'
    END AS sinal
FROM effective e
JOIN public.monitored_products p ON p.item_id = e.item_id
LEFT JOIN public.competitor_shops s ON s.shop_id = p.shop_id
LEFT JOIN velo v ON v.item_id = e.item_id
WHERE COALESCE(e.sold_30_days, 0) > 0
  AND e.price > 0
ORDER BY opportunity_score DESC;

COMMIT;
