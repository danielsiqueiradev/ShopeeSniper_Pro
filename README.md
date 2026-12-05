# ShopeeSniper Pro

Inteligência de mercado open-source pra Shopee BR — o "Avantpro/Shopdora
grátis": extensão Chrome que intercepta passivamente os dados internos da
Shopee (zero proxy, zero anti-bot) + backend FastAPI com unit economics
reverso, opportunity score e pain miner + snapshots históricos no Supabase.

## Estrutura

```
database/
  migrations/001_supabase_schema.sql   # tabelas, view LAG, RPC de ingest
  seed_test_data.sql                   # dados de exemplo
apps/
  avantpro-clone-ext/                  # extensão Chrome MV3 (vanilla JS)
  backend-engine/                      # FastAPI + testes pytest
  web-dashboard/                       # Next.js (scaffold)
```

## 1) Supabase (banco)

1. Crie um projeto em [supabase.com](https://supabase.com).
2. No **SQL Editor**, rode `database/migrations/001_supabase_schema.sql`.
3. (Opcional) Rode `database/seed_test_data.sql` pra ver dados de exemplo.
4. Anote `SUPABASE_URL` e a `service_role` key (Settings → API).

O coração é `product_daily_snapshots` (`UNIQUE(item_id, snapshot_date)`) +
a view `vw_sales_by_date_velocity`, que usa `LAG(historical_sold)` pra
derivar **vendas exatas por dia** — a Shopee só expõe o acumulado.

## 2) Backend (FastAPI)

```bash
cd apps/backend-engine
python -m venv .venv && .venv\Scripts\activate     # Windows
pip install -r requirements.txt
copy .env.example .env                              # edite as chaves
uvicorn app.main:app --reload --port 8000
```

Docs interativas: http://localhost:8000/docs

### Chave secreta do backend

1. Daniel: gere uma chave nova com `openssl rand -hex 32` e guarde-a em um
   gerenciador de segredos. Não reutilize credenciais do Supabase ou da Shopee.
2. Cadastre a chave como `BACKEND_API_KEY` no ambiente privado do serviço FastAPI
   e reinicie o serviço. Para rodar localmente com `.env`, inicie o Uvicorn com
   `--env-file .env`. Sem a variável, as rotas `/ingest/*` e `/official/*`
   retornam `503`; `/health` e `/analytics/*` continuam públicas.
3. Nos clientes autorizados, envie `X-API-Key` com o mesmo valor. Na extensão,
   abra `chrome://extensions` → **Service worker** → **Console** e configure
   `chrome.storage.local.set({ backendApiKey: "<chave>", backendUrl: "http://localhost:8000" })`.
   Use apenas instalações sob seu controle: essa chave também dá acesso às
   rotas da loja oficial. Fora de localhost, use HTTPS e permita apenas a origem
   do seu backend nas permissões da extensão. Não inclua a chave no pacote nem
   no Git.
4. Verifique no terminal, sem chamar a Shopee nem gravar dados:

   ```bash
   BACKEND_URL=http://localhost:8000 # use a URL real do seu backend
   curl -i "$BACKEND_URL/ingest/health" # esperado: 401
   read -rsp 'Chave do backend: ' BACKEND_API_KEY; printf '\n'
   printf 'X-API-Key: %s\n' "$BACKEND_API_KEY" | curl -i -H @- "$BACKEND_URL/ingest/health" # esperado: 200
   unset BACKEND_API_KEY
   ```

### Endpoints principais

| Método | Rota | O que faz |
|---|---|---|
| POST | `/ingest/payload` | Recebe payload da extensão, normaliza (÷100000) e faz upsert no Supabase via RPC |
| POST | `/analytics/unit-economics` | Lucro líquido, taxas detalhadas, breakeven ROAS, **CMV Teto** |
| POST | `/analytics/opportunity-score` | Score 0–100 (velocidade + freshness + vulnerabilidade) |
| POST | `/analytics/sales-by-date` | Deltas diários de uma série de snapshots |
| POST | `/analytics/pain-miner` | Categoriza reviews 1–3★ e gera checklist de fornecedor |
| GET  | `/official/orders` | Pedidos da sua loja (Open Platform v2, precisa de credenciais) |
| GET  | `/official/orders/{sn}/escrow` | Auditoria das taxas reais descontadas |

### Testes

```bash
cd apps/backend-engine
python -m pytest -q        # 59 testes — taxas, CMV teto, LAG, score, HMAC
```

## 3) Extensão Chrome

1. Abra `chrome://extensions` → ative **Modo do desenvolvedor**.
2. **Carregar sem compactação** → selecione `apps/avantpro-clone-ext/`.
3. Navegue na `shopee.com.br` normalmente:
   - **Busca**: barra superior com volume 30d, receita 30d, ticket médio,
     filtros 🔥 Rising Stars / 🎯 Weak Sellers e 📥 Export CSV.
   - **Cards**: badge com data de criação, velocidade, receita 30d,
     margem pós-Shopee e **CMV Teto pra 20% de lucro**.
   - **PDP**: drawer lateral com tabela de variações/SKUs, card de
     vulnerabilidade do vendedor, pain miner de reviews negativas e
     download de mídia sem marca d'água.

O interceptor roda em `world: MAIN` (document_start) e só **lê** respostas
de `/api/v4/...` — nunca modifica requests. Configs opcionais em
`chrome.storage.local`: `backendUrl`, `backendApiKey`, `supabaseUrl`, `supabaseKey`.

## 4) Dashboard web

No painel **Trackados**, use **🔎 Vendas 30d: pendentes** para buscar os
itens que ainda não têm vendas 30d no snapshot de hoje, mesmo que haja uma
seleção. Para buscar só os itens marcados, use **🔎 Vendas 30d: seleção**.
A varredura abre a vitrine de cada loja uma vez por rodada, sem palavra-chave,
solicitando a ordenação por vendas. Com a extensão atualizada e recarregada,
o Chrome abre até 20 lojas em uma única aba de fundo, em intervalos de cerca de
30 segundos. O painel mostra quantas lojas entraram na rodada, de todas as
elegíveis. Aguarde a fila terminar antes de iniciar outra rodada; cada nova
rodada prioriza as lojas que ainda não entraram numa fila do dia.
Em **Diagnóstico da última varredura de vendas 30d**, copie o resumo por
item, com as rotas capturadas e eventuais erros da Shopee. O resumo fica
na extensão e indica o que a aba encontrou, não o que foi gravado.
“Busca vazia” indica que uma resposta de listagem trouxe zero itens.
Só entram no indicador os valores gravados no Supabase: uma busca pode
não mostrar o item ou não fornecer o dado. O texto
“X vendidos” do card não é tratado como vendas de 30 dias. A varredura
das páginas de produto (**🔁 Varrir PDPs** e **🔁 Todas as PDPs**) continua
disponível para os outros campos, mas não abre vitrines.
Na resposta de busca, o contador do card só preenche o mensal se tiver
rótulo explícito de mês. Sem esse rótulo, só pode preencher o acumulado.
O diagnóstico mostra os campos de vendas da resposta para o item rastreado.
Valores com vírgula e sufixo `mil`/`k` são lidos em pt-BR (`1,2 mil` = 1.200);
contagens explicitamente mensais com `+` ficam em `sold_30_days_floor`
(ex.: `1mil+` = pelo menos 1.000), sem preencher `sold_30_days`.

```bash
cd apps/web-dashboard
npm install
npm run dev        # http://localhost:3000
```

## Taxas padrão (editáveis via .env)

| Taxa | Valor |
|---|---|
| Comissão | 14% (teto R$ 100/item) |
| Frete grátis | +6% |
| Taxa fixa | R$ 4,00/item (metade do preço se < R$ 8) |
| Imposto (Simples) | 6% |
| Ads (ACOS est.) | 8% |

> ⚠️ Uso educacional. Interceptar dados exibidos no seu próprio navegador
> é a técnica padrão dessas ferramentas, mas respeite os Termos da Shopee
> e não revenda dados. Credenciais oficiais (partner_id/key) só vêm do
> programa de desenvolvedores da Shopee Open Platform.
