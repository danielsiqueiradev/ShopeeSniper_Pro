# Transição para escritas autenticadas (migration 015)

A 015 habilita explicitamente o role `authenticated` para escrever em
`tracked_items` e `item_costs`, inserir em `bot_reports` e executar
`ingest_shopee_batch`. Ela mantém a escrita `anon`, a leitura pública
existente e o acesso ao RPC. As avaliações de fornecedores (014) não mudam.
Este PR não cria contas, não aplica a migration e não muda os clientes.

## Contas e login dos bots

Depois da aprovação do Daniel, crie no Supabase Auth (Authentication → Users)
cinco contas Email/Password confirmadas: uma para cada bot e uma para a
extensão. Não compartilhe a mesma conta entre elas. Nos ambientes dos bots,
configure `SUPABASE_URL` e `SUPABASE_ANON_KEY`, mais `SUPABASE_AUTH_EMAIL`
e `SUPABASE_AUTH_PASSWORD` com as credenciais **daquele** bot no gerenciador
de segredos. Estes nomes são para os novos clientes de Auth, não para o
FastAPI existente. Não use service key, nem registre senhas ou tokens.

1. No início da execução, use `signInWithPassword({ email, password })`
   no cliente Supabase inicializado com a anon key ou faça
   `POST /auth/v1/token?grant_type=password` com `apikey: <anon key>`,
   `Content-Type: application/json` e corpo JSON `{ "email": "...", "password": "..." }`.
2. Para escrever, mantenha o método, o corpo e os cabeçalhos de upsert
   existentes. Envie `apikey: <anon key>` e troque apenas o bearer da
   anon key por `Authorization: Bearer <access_token da sessão>`.
3. Em processos longos, renove antes da expiração via SDK ou
   `POST /auth/v1/token?grant_type=refresh_token` com a mesma anon key e
   corpo `{ "refresh_token": "..." }`. Substitua ambos os tokens pelos
   novos. Se a sessão não puder ser renovada, faça login novamente; não
   volte silenciosamente para anon se o cliente já estiver configurado
   para autenticar.

| Conta | Escritas que passam a usar o JWT dessa conta |
|---|---|
| LIZ | `POST /rest/v1/bot_reports` com `bot: "liz"` (relatórios e tarefas). |
| HUNTER | `POST /rest/v1/bot_reports` com `bot: "hunter"` e `POST /rest/v1/tracked_items` para cadastrar/atualizar candidatos. |
| TRADER | `POST /rest/v1/bot_reports` com `bot: "trader"` e `POST /rest/v1/item_costs` para custo/estado da cotação. |
| FORGE | `POST /rest/v1/bot_reports` com `bot: "forge"`; ao operar a ingestão diretamente, `POST /rest/v1/rpc/ingest_shopee_batch`. |
| Extensão | `POST /rest/v1/rpc/ingest_shopee_batch`, `POST /rest/v1/tracked_items` (upsert) e `DELETE /rest/v1/tracked_items?item_id=eq.<id>`. |

Para upsert use `Prefer: resolution=merge-duplicates`. Para o RPC o
envelope segue `{ "payload": { "items": [...] } }`. O campo `bot` continua
uma convenção de operação: a 015 não vincula a linha ao UID da sessão e
não dá permissões diferentes a cada conta. Qualquer conta com o role
`authenticated` recebe as permissões acima.

## Extensão MV3

Em uma atualização separada de `apps/avantpro-clone-ext`, adicione login
interativo numa página de opções da extensão com a conta dedicada. Não
embuta a senha no bundle nem a repasse à página da Shopee. Use
`supabaseUrl` e `supabaseKey` já configurados como URL e **anon key**.
Centralize a sessão e a renovação no service worker; se guardar a sessão
para sobreviver à suspensão do worker, limite o armazenamento a contextos
confiáveis da extensão e limpe-o no logout. Troque o bearer nas chamadas
diretas de `ingest`, `ingestItems` e `syncTrack` em
`src/background.js`; nenhuma configuração de login é lida pela versão
atual. GETs públicos podem seguir com a anon key.

O envio de `postBackend` a `/ingest/payload` é um caminho separado: não
repasse tokens da extensão a ele. Se o backend opcional ainda persistir
no Supabase, migre-o separadamente ou não o conte como ingestão autenticada
da extensão. Não faça novo uso de service key.

## Antes de fechar anon (outro PR)

1. Valide as escritas de cada conta em ambiente de teste e confirme que o
   JWT tem `role: authenticated` e o `sub` esperado, sem gravar o token.
   Valide também o dashboard: hoje `apps/dashboard/index.html` usa anon
   em `sb()` inclusive para editar custos, cadastrar e remover itens.
   Migre quem ainda precisa escrever por ele para uma sessão Auth antes
   do corte.
2. Confirme que o cadastro público de usuários não permite contornar o
   corte. Se o projeto precisar de usuários não operadores, restrinja
   os escritores explicitamente antes de fechar anon.
3. Só depois da migração de todos os clientes, em outro PR, remova as
   políticas anon `write_all` das duas tabelas e `insert_all` de
   `bot_reports`, e revogue os privilégios de escrita correspondentes.
   Para o RPC, revogue `EXECUTE` de **PUBLIC e anon** (revogar só de
   anon não remove a permissão herdada de PUBLIC), mantendo o grant
   explícito de `authenticated`. Confira privilégios herdados e leitura
   pública; não altere o insert anon de avaliações de fornecedores.
