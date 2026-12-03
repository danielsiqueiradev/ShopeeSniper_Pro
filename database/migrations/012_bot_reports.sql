-- ============================================================================
-- Migration 012 — bot_reports: barramento de comunicação do time de bots
--
-- Bots não conversam entre si — escrevem aqui, a LIZ lê e responde.
-- Convenção (ver ops/README.md):
--   tipo = 'report'    → entrega diária/semanal do bot
--        = 'alert'     → bloqueio/anomalia que precisa da LIZ/Daniel
--        = 'task'      → ordem da LIZ pra um bot (alvo no campo `para`)
--        = 'done'      → confirmação da task (referência em ref_id)
-- RLS: leitura aberta (anon), insert aberto — mesmo padrão das outras
-- tabelas do projeto (a escrita real fica protegida por convenção,
-- não por chave). Idempotente. Rode no SQL Editor.
-- ============================================================================

CREATE TABLE IF NOT EXISTS bot_reports (
    id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    bot         TEXT NOT NULL,            -- liz|hunter|trader|forge
    para        TEXT,                     -- destinatário quando tipo='task'
    tipo        TEXT NOT NULL DEFAULT 'report',
    dia         DATE NOT NULL DEFAULT CURRENT_DATE,
    titulo      TEXT,
    conteudo    TEXT NOT NULL,
    ref_id      BIGINT,                   -- id do report respondido
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_bot_reports_dia  ON bot_reports(dia DESC);
CREATE INDEX IF NOT EXISTS idx_bot_reports_bot  ON bot_reports(bot, dia DESC);
CREATE INDEX IF NOT EXISTS idx_bot_reports_tipo ON bot_reports(tipo, dia DESC);

ALTER TABLE bot_reports ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS read_all   ON bot_reports;
CREATE POLICY read_all   ON bot_reports FOR SELECT USING (true);

DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_policy
                   WHERE polrelid = 'bot_reports'::regclass AND polname = 'insert_all') THEN
        CREATE POLICY insert_all ON bot_reports FOR INSERT WITH CHECK (true);
    END IF;
END $$;
