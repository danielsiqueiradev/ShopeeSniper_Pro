# Ops — Convenção de operação do time de bots

Como o time se comunica e o que cada um lê/escreve.

Para migrar as escritas para Supabase Auth, veja o
[guia por bot e extensão](authenticated-writes.md).

## Barramento: `bot_reports` (Supabase, migration 012)

Bots não conversam direto — publicam na tabela, a LIZ lê e responde.

| campo | uso |
|---|---|
| `bot` | quem escreve: `liz hunter trader forge` (time de 4) |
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
