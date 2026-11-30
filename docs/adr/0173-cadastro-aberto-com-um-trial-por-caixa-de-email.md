# ADR-0173: Com o cadastro aberto, cada caixa de e-mail ganha um Trial, quem foi convidado entra no workspace que convidou, e a API e o run worker só sobem com `BILLING_ENFORCEMENT=on`

Status: proposta
Data: 2026-11-29
Origem: #1413. Emenda o ADR-0127. Decisões do fundador em 2026-11-28: cadastro aberto, cada pessoa que cria acesso tem o seu workspace no Trial (sem cartão) e convida os colegas. Critérios acrescentados pela revisão independente (Codex) dos discoveries, 2026-11-28.

## Contexto

O ADR-0127 abriu a chave `SIGN_UP=open`, mas com ela qualquer pessoa autenticada criava um workspace, mesmo com o endereço não confirmado, quantas vezes quisesse trocando de workspace, e sem limite de volume. Desde o ADR-0157 cada workspace criado pela web nasce no Trial com créditos promocionais, e os Runs gastam modelo na conta do Ágora. Abrir o cadastro sem travas é abrir uma torneira de créditos.

## Decisão

- **A chave continua a do ADR-0127.** `SIGN_UP=invite` (padrão) mantém o cadastro por convite do operador, com a lista de espera; `SIGN_UP=open` abre. Voltar ao convite é trocar a variável, sem código.
- **Falha fechada.** Com `SIGN_UP=open`, a API e o run worker recusam subir sem `BILLING_ENFORCEMENT=on` (ADR-0151): só o enforcement para os Runs de um Trial quando os créditos acabam. O run worker lê `SIGN_UP` só para essa recusa e, com `NODE_ENV=production`, não sobe sem ela: um worker que a esquecesse rodaria ao lado de uma API com o cadastro aberto. O staging precisa dos dois ligados para testar o cadastro aberto; produção também, antes de abrir.
- **Endereço confirmado nos dois modos.** `canCreateWorkspace` exige `emailVerified` também com o cadastro aberto, lido do banco na transação que cria o workspace.
- **Um Trial por caixa de e-mail.** Tabela global `trial_claim`, com e-mail único, gravada na transação que cria o workspace pela web (`takeSignUp`, `INSERT … ON CONFLICT DO NOTHING`): a constraint decide sob concorrência, e a checagem antes dela só dá a recusa legível `trial_already_used`. A identidade é normalizada (`trialIdentityOf`): minúsculas, sem `+tag` e, no Gmail, sem os pontos e com `googlemail.com` igual a `gmail.com`. A normalização vale só para o Trial; login e convites continuam com o endereço como a pessoa digitou. Global como `signup_invite` (ADR-0127): existe antes do workspace e sobrevive a ele e à pessoa (`user_id` vira `null`), para o endereço continuar contando.
- **Quem foi convidado entra, não cria.** Com um convite de membro pendente para o endereço confirmado, em qualquer modo, criar é recusado (`workspace_invite_pending`) e `GET /me` lista os workspaces em `signUp.invitedTo`; a um endereço não confirmado não lista nenhum. Quem entra decide `canJoinInvitedWorkspace`, no `policy`. `POST /me/join { workspaceId }` entra como member sem o link: trava o convite (`FOR UPDATE`), segura a linha do workspace e entra na Room padrão pelo mesmo caminho do aceite pelo link (ADR-0026, ordem de travas; ADR-0029). Um workspace que não convidou a pessoa responde 404.
- **Limites de volume, só com o cadastro aberto.** Por endereço de rede, `SIGN_UP_DAILY_LIMIT_PER_IP` (padrão 5) tentativas por dia, contadas no Valkey (`countInWindow`, janela de um dia a partir da primeira tentativa), com o SHA-256 do `X-Real-IP` na chave; o endereço é o que o nginx escreve a partir da conexão, como o login do Better Auth já lê, e o `X-Forwarded-For` o cliente escreve. Por todos juntos, o orçamento diário de Trials novos `SIGN_UP_DAILY_LIMIT` (padrão 200), contado no banco pelos `trial_claim` das últimas 24 horas, na transação que cria o workspace e sob um `pg_advisory_xact_lock` que todas as criações dividem: só Trial concedido conta, e uma tentativa recusada ou que perde a corrida pela mesma caixa não gasta vaga. Uma tentativa que o cadastro recusaria é recusada antes de criar qualquer coisa. Passar de qualquer limite responde 429 `rate_limited`. **Limite conhecido:** atrás do Cloudflare e do Railway, o `$remote_addr` do nginx é o endereço do proxy, e todas as pessoas dividem a cota por IP; a cadeia confiável do endereço real é a #1425. Até lá a cota por IP é configurável e o orçamento diário segue limitando o total.
- **Risco aceito: worker com par divergente.** A falha fechada vale em cada processo, não entre eles: um run worker com `invite`/`off` ao lado de uma API com `open`/`on` sobe. Aceito pelo orquestrador em 2026-11-30, porque a admissão do Run na API já recusa sem crédito quando a API tem o enforcement, e um worker divergente só deixa de parar um Run no meio (perda limitada a um Run). No Railway, `SIGN_UP` e `BILLING_ENFORCEMENT` são variáveis compartilhadas pelos dois serviços.
- **Observabilidade.** `agora.signup.count{agora.signup.path=new|invite}` (criação pela web; entrada por convite, pelo link ou por `POST /me/join`) e `agora.signup.refusal.count{agora.signup.refusal_reason}` (os códigos de recusa, `rate_limited` e `budget_exhausted`). Nenhum leva e-mail, nome, pessoa ou endereço de rede (ADR-0014).

## Alternativas rejeitadas

- **Um Trial por pessoa (`user_id`) em vez de por caixa de e-mail**: a mesma caixa com outro `+tag` vira outra pessoa e outro Trial.
- **Contar o limite por IP só nas criações que deram certo**: pede ler e depois gravar, e duas tentativas ao mesmo tempo passam juntas; contar a tentativa é atômico.
- **Orçamento diário no Valkey, contando tentativas**: uma tentativa recusada, ou a que perde a corrida pela mesma caixa, gastaria a vaga de um Trial que ninguém recebeu (revisão da #1413).
- **Marca no Valkey que a API grava e o worker confere a cada Run**: fecharia o par divergente entre processos, mas a perda que evita é de um Run, e a variável compartilhada no Railway resolve na implantação.
- **Ler o IP do `X-Forwarded-For`**: o cliente escreve o cabeçalho e escolhe o próprio balde.
- **Cadastro aberto com `BILLING_ENFORCEMENT=off` e só um aviso na documentação**: um deploy esquecido abriria Trials sem parada de gasto.
- **Entrar pelo domínio verificado neste ADR**: a revisão pediu consentimento do workspace e validade da prova antes de mostrar a opção; foi para a #1418, que emenda o ADR-0109.

## Consequências

Quem criou workspace antes desta mudança não tem `trial_claim`; a regra vale dali em diante. Outros provedores com alias (Outlook, iCloud) não são normalizados além do `+tag`. Um ataque de muitos endereços de rede pode esgotar o orçamento diário e barrar cadastros legítimos até o dia seguinte; é o preço de ter teto, e o operador sobe o teto pela variável.

## Como é conferido

`packages/domain/src/modules/policy/can-create-workspace.unit.test.ts`, `packages/domain/src/modules/policy/can-join-invited-workspace.unit.test.ts`, `packages/domain/src/modules/identity/trial-identity.unit.test.ts`, `packages/domain/src/modules/onboarding/sign-up-entry.int.test.ts` (inclui a concorrência do Trial e os dois workspaces), `apps/api/src/routes/signup.routes.int.test.ts`, `apps/api/src/config.unit.test.ts`, `apps/run-worker/src/config.unit.test.ts`, `packages/telemetry/src/signup-metrics.unit.test.ts`, `apps/web/src/screens/JoinWorkspace.test.tsx`, `apps/web/src/App.test.tsx` e a jornada `e2e/sign-up.spec.ts`.
