# Transição para escritas autenticadas (migration 015)

A 015 autoriza cada identidade Supabase Auth a fazer as escritas da sua
função. Ela mantém a escrita `anon`, a leitura pública existente e o
acesso anon ao RPC. As avaliações de fornecedores (014) não mudam.
Este PR não cria contas, não aplica a migration e não muda os clientes.

## Contas e login dos bots

Depois do merge e da aplicação da 015 pelo Daniel, crie no Supabase Auth
(Authentication → Users) as seis contas Email/Password confirmadas abaixo.
Substitua `<dominio-controlado>` pelo domínio que o Daniel administra; use
um endereço e uma senha diferentes para cada conta.

| Identidade | Usuário de login | Escritas autorizadas |
|---|---|---|
| LIZ | `liz@<dominio-controlado>` | `POST /rest/v1/bot_reports` com `bot: "liz"`, inclusive tarefas. |
| HUNTER | `hunter@<dominio-controlado>` | `POST /rest/v1/bot_reports` com `bot: "hunter"`; insert/upsert e update em `/rest/v1/tracked_items`. |
| TRADER | `trader@<dominio-controlado>` | `POST /rest/v1/bot_reports` com `bot: "trader"`; insert/upsert e update em `/rest/v1/item_costs`. |
| FORGE | `forge@<dominio-controlado>` | `POST /rest/v1/bot_reports` com `bot: "forge"`; `POST /rest/v1/rpc/ingest_shopee_batch` para ingestão direta. |
| HERALD (marketing) | `herald@<dominio-controlado>` | `POST /rest/v1/bot_reports` com `bot: "herald"`; não publica tarefas nem escreve no tracker, nos custos ou na ingestão. |
| Extensão | `extension@<dominio-controlado>` | `POST /rest/v1/rpc/ingest_shopee_batch`; upsert, update e delete em `/rest/v1/tracked_items`. |

No SQL Editor, o Daniel pode vincular o UID de cada conta sem service key.
Preencha o domínio antes de rodar; se alguma conta não existir, nenhuma
associação desse bloco será gravada.

```sql
DO $$
DECLARE
    writer text;
    uid uuid;
    domain text := '<dominio-controlado>';
BEGIN
    FOREACH writer IN ARRAY ARRAY['liz', 'hunter', 'trader', 'forge', 'herald', 'extension'] LOOP
        SELECT id INTO STRICT uid FROM auth.users WHERE email = writer || '@' || domain;
        INSERT INTO ssp_private.writers (writer_name, user_id)
        VALUES (writer, uid)
        ON CONFLICT (writer_name) DO UPDATE SET user_id = EXCLUDED.user_id;
    END LOOP;
END $$;
```

As políticas consultam `auth.uid()` e esse vínculo privado, não campos
editáveis do usuário. Contas não vinculadas não ganham acesso autenticado
a essas escritas. Isso não impede chamadas anon enquanto o acesso legado
estiver aberto; também não muda as avaliações de fornecedores.

Nos ambientes dos bots, configure `SUPABASE_URL` e `SUPABASE_ANON_KEY`,
mais `SUPABASE_AUTH_EMAIL`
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

Para upsert use `Prefer: resolution=merge-duplicates`. Para o RPC o
envelope segue `{ "payload": { "items": [...] } }`. Em `bot_reports`, use o
seu próprio nome no campo `bot`; só a LIZ publica `tipo: "task"` com JWT.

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
2. Confira os seis vínculos em `ssp_private.writers` e valide que uma
   conta autenticada sem vínculo não consegue escrever nessas tabelas
   nem chamar o RPC.
3. Só depois da migração de todos os clientes, em outro PR, remova as
   políticas anon `write_all` das duas tabelas e `insert_all` de
   `bot_reports`, e revogue os privilégios de escrita correspondentes.
   Para o RPC, revogue o `EXECUTE` de `anon` na função pública e confirme
   que `PUBLIC` não recebe o privilégio por outro caminho. Mantenha o
   grant de `authenticated` e a checagem de FORGE/extensão. Confira
   privilégios herdados e leitura pública; não altere o insert anon
   de avaliações de fornecedores.

A partir da 015, mudanças no corpo da ingestão devem usar
`ssp_private.ingest_shopee_batch`; a função pública é a porta de acesso.
Não reaplique isoladamente a 001/013 (função pública) ou 003/007/012
(políticas antigas) sobre a 015; isso pode sobrescrever as restrições.
