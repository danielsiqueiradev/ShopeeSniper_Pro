# Ops — Convenção de operação do time de bots

Como o time se comunica e o que cada um lê/escreve.

Para migrar as escritas para Supabase Auth, veja o
[guia por bot e extensão](authenticated-writes.md).

## Barramento: `bot_reports` (Supabase, migration 012)

Bots não conversam direto — publicam na tabela, a LIZ lê e responde.

| campo | uso |
|---|---|
| `bot` | quem escreve: `liz hunter trader forge herald` (HERALD: marketing) |
| `tipo` | `report` (entrega) · `alert` (bloqueio/anomalia) · `task` (ordem da LIZ) · `done` (confirmação) |
| `para` | destinatário quando `tipo='task'` |
| `dia` | dia do ciclo |
| `titulo` | resumo de 1 linha |
| `conteudo` | corpo: máx ~10 linhas, 🔴 bloqueio \| 🟡 decisão \| 🟢 progresso |
| `ref_id` | id do report respondido (pra `done`) |

### Queries padrão (REST, anon key)

```text
# LIZ lê o dia
/bot_reports?dia=eq.YYYY-MM-DD&order=created_at.asc

# Bot lê suas tasks
/bot_reports?tipo=eq.task&para=eq.hunter   # hunter|trader|forge&order=created_at.desc&limit=10

# Bot publica
POST /bot_reports  {"bot":"hunter","tipo":"report","titulo":"...","conteudo":"..."}
```

## Fornecedores e compras (migration 014)

O Trader registra em `supplier_purchase_ratings` **uma avaliação por compra
concluída**, não por produto nem por cotação. As quatro notas vão de 1 (pior)
a 5 (melhor). Use uma referência interna estável e não sensível em
`purchase_ref`; o banco rejeita referências repetidas para o mesmo fornecedor.

```text
# Buscar o ID do fornecedor
GET /suppliers?name=eq.Utimix&select=id,name

# Registrar uma compra (exemplo; use o ID encontrado acima)
POST /supplier_purchase_ratings
{"supplier_id":42,"purchase_ref":"compra-0001","purchased_on":"2026-05-01","price_rating":5,"service_rating":4,"delivery_rating":4,"overall_rating":4}

# Consultar ranking geral ou comparar por critério
GET /vw_supplier_ratings?order=overall_rank.asc.nullslast,name.asc
GET /vw_supplier_ratings?order=avg_price_rating.desc.nullslast,purchase_count.desc,name.asc
```

O ranking geral usa a média da nota geral e, no empate, a quantidade de compras
avaliadas. Fornecedores sem compras avaliadas têm contagem zero e ficam sem
média nem posição. `item_costs` continua guardando cotações por produto; o
`supplier_url` é um link de cotação, não um identificador do fornecedor.

Como em `bot_reports`, o REST permite leitura e inclusão de avaliações com
a chave anon; a atribuição exclusiva ao Trader é uma convenção operacional,
não uma identidade verificada pelo banco. Não inclua contatos ou dados de
pedido que não possam ser expostos.

## Cadência

- **Diário**: cada bot publica 1 `report` até 10h; LIZ consolida até 11h
- **Semanal** (segunda): LIZ publica revisão + task board da semana
- **Alertas**: a qualquer hora — `tipo=alert` sempre escala pro Daniel

## Diretório

- `ops/reports/` — opcional: dumps/exports longos que não cabem na tabela
- `ops/state/` — estado durável por bot (nichos varridos, filas, checkpoints)

## Guardrails do time (valem pra todos)

1. Tese do produto é lei: 30–300 vendas/mês, R$15–120, brecha explorável
   obrigatória. Incumbente sólido não é oportunidade.
2. Coleta Shopee é **passiva** — nenhum bot torna proativa sem o Daniel.
3. Ações irreversíveis (delete em massa, pedido real, msg a fornecedor)
   só com aprovação explícita do Daniel.
4. Número sem fonte não existe: toda métrica cita tabela/coluna.
5. Service key NUNCA entra em prompt/log — só anon key (RLS protege).
