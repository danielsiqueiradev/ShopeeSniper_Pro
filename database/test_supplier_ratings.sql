-- Teste com psql em banco PostgreSQL 15+ descartável, com os roles anon e authenticated.
\set ON_ERROR_STOP on
BEGIN;

\ir migrations/013_supplier_ratings.sql

SET LOCAL ROLE anon;

DO $$
DECLARE
    utimix_id BIGINT := (SELECT id FROM suppliers WHERE name = 'Utimix');
    mega_id BIGINT := (SELECT id FROM suppliers WHERE name = 'Mega Toys');
    qtag_id BIGINT := (SELECT id FROM suppliers WHERE name = 'Qtag');
BEGIN
    IF (SELECT COUNT(*) FROM suppliers) <> 78 OR
       (SELECT COUNT(*) FROM vw_supplier_ratings
        WHERE purchase_count = 0 AND avg_overall_rating IS NULL AND overall_rank IS NULL) <> 78 THEN
        RAISE EXCEPTION 'Expected 78 seeded suppliers with no ratings';
    END IF;

    INSERT INTO supplier_purchase_ratings
        (supplier_id, purchase_ref, purchased_on, price_rating, service_rating, delivery_rating, overall_rating)
    VALUES
        (utimix_id, 'test-1', CURRENT_DATE, 1, 5, 2, 3),
        (utimix_id, 'test-2', CURRENT_DATE, 5, 3, 4, 5),
        (mega_id, 'test-1', CURRENT_DATE, 5, 5, 5, 4),
        (qtag_id, 'test-1', CURRENT_DATE, 5, 5, 5, 5);

    BEGIN
        INSERT INTO supplier_purchase_ratings
        VALUES (DEFAULT, utimix_id, 'test-1', CURRENT_DATE, 5, 5, 5, 5);
        RAISE EXCEPTION 'Expected duplicate purchase to fail';
    EXCEPTION WHEN unique_violation THEN NULL;
    END;

    BEGIN
        INSERT INTO supplier_purchase_ratings
        VALUES (DEFAULT, utimix_id, 'test-3', CURRENT_DATE, 6, 5, 5, 5);
        RAISE EXCEPTION 'Expected out-of-range rating to fail';
    EXCEPTION WHEN check_violation THEN NULL;
    END;

    BEGIN
        INSERT INTO supplier_purchase_ratings
        VALUES (DEFAULT, 0, 'test-3', CURRENT_DATE, 5, 5, 5, 5);
        RAISE EXCEPTION 'Expected unknown supplier to fail';
    EXCEPTION WHEN foreign_key_violation THEN NULL;
    END;
END $$;

RESET ROLE;

UPDATE suppliers SET website_url = 'https://example.com/' WHERE name = 'Utimix';

\ir migrations/013_supplier_ratings.sql

SET LOCAL ROLE anon;

DO $$
BEGIN
    IF (SELECT COUNT(*) FROM suppliers) <> 78 OR NOT EXISTS (
        SELECT 1 FROM vw_supplier_ratings
        WHERE name = 'Utimix' AND website_url = 'https://example.com/'
          AND purchase_count = 2 AND avg_price_rating = 3 AND avg_service_rating = 4
          AND avg_delivery_rating = 3 AND avg_overall_rating = 4 AND overall_rank = 2
    ) OR NOT EXISTS (
        SELECT 1 FROM vw_supplier_ratings WHERE name = 'Mega Toys' AND overall_rank = 3
    ) OR NOT EXISTS (
        SELECT 1 FROM vw_supplier_ratings WHERE name = 'Qtag' AND overall_rank = 1
    ) OR NOT EXISTS (
        SELECT 1 FROM vw_supplier_ratings
        WHERE name = 'Avião Branco' AND purchase_count = 0 AND overall_rank IS NULL
    ) THEN
        RAISE EXCEPTION 'Reapply changed seeded data or rankings do not match purchases';
    END IF;
END $$;

ROLLBACK;
\echo 'Supplier rating smoke test passed (2 migration runs; seeds, constraints, averages and ranks)'
