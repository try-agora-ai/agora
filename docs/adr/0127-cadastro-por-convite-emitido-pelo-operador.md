# ADR-0127: No lançamento, só cria workspace quem tem um convite de cadastro, emitido pelo operador por um comando da API

Status: proposta; emendada pelo ADR-0173 (#1413: o cadastro aberto exige endereço confirmado, um Trial por caixa de e-mail, limites de volume e `BILLING_ENFORCEMENT=on`)
Data: 2026-11-17
Origem: #1074. Decisão do fundador em 2026-11-17: cadastro por convite no lançamento, porque os Runs gastam modelo na conta do Ágora e não há teto de gasto por workspace.

## Decisão

- **Convite de cadastro por e-mail.** O operador do Ágora emite um convite para um endereço (`signup_invite`). Quem entra com esse endereço, confirmado pelo provedor (Google, Microsoft ou link por email), cria um workspace. Não há código nem link secreto: o convite não serve para outro endereço por construção. Estados `pending`, `used`, `revoked`; `expired` é derivado de `expires_at`, como no convite (ADR-0026). Emitir de novo para um endereço com convite pendente renova a validade (padrão de 14 dias). O operador recebe uma linha por endereço, e o endereço recebe um e-mail (`signup_invite`) quando há provedor.
- **Regra no `policy`.** `canCreateWorkspace` decide: com cadastro por convite, só com convite pendente, não vencido, e endereço confirmado; um convite usado conta como nenhum. A criação pela web (`createWorkspaceWithOnboarding`) trava o convite (`FOR UPDATE`) e o marca `used` na mesma transação que cria o workspace, então ele serve uma vez. A recusa é `403` com `signup_invite_required`, `signup_invite_expired`, `signup_invite_revoked` ou `email_unverified`.
- **Só a criação pela web passa pela regra.** Entrar num workspace existente por convite de um membro (`acceptInvite`) não muda. Os dados de exemplo, as demonstrações e as factories de teste, que são do operador, criam sem convite.
- **Lista de espera.** Quem entra sem convite vê "Agora is invite-only for now" e "Join the waitlist" (`POST /me/waitlist`), que guarda o pedido uma vez por pessoa (`waitlist_entry`). `GET /me` diz à web o estado do cadastro (`signUp`) de quem não tem workspace.
- **Sem deploy.** O operador usa `bun run --filter @agora/api signup-invites invite|revoke|list|waitlist`, ou, no contêiner da API, `railway ssh --service api` e `node dist/signup-invites.mjs …`. Os endereços aparecem só no terminal do operador.
- **Chave de configuração.** `SIGN_UP=invite` (padrão) ou `open`; com `open`, qualquer pessoa autenticada cria o workspace, como antes.
- **Tabelas globais.** `signup_invite` e `waitlist_entry` não têm `workspace_id`: existem antes do workspace que permitiriam criar, como `user` (ADR-0020). Só o comando do operador e o cadastro da própria pessoa as leem (`dangerously…`).
- **Observabilidade.** As linhas `signup invite used` (com o id do convite e do workspace) e `waitlist joined` (sem campos) são as fontes dos contadores; nenhuma leva e-mail nem nome.

## Alternativas rejeitadas

- **Código de convite digitado na tela**: mais uma tela e um segredo que pode ser repassado; o e-mail confirmado já identifica a pessoa.
- **Página de administração do operador na web**: pede um papel de operador acima dos workspaces, que o produto não tem; o comando basta para o volume do lançamento.
- **Lista de e-mails permitidos numa variável de ambiente**: mudar a lista pede um novo deploy do serviço e não registra uso nem revogação.
- **Teto de gasto por workspace**: fora do escopo; o cadastro por convite o dispensa no lançamento.

## Como é conferido

`packages/domain/src/modules/policy/can-create-workspace.unit.test.ts`, `packages/domain/src/modules/identity/signup-invite.int.test.ts`, `apps/api/src/routes/signup.routes.int.test.ts` (inclui a entrada por convite de membro), `apps/api/src/signup-invites-command.int.test.ts`, `apps/api/src/config.unit.test.ts`, `apps/web/src/screens/InviteOnly.test.tsx` e `apps/web/src/App.test.tsx`.
