# ADR-0020: O login roda no nosso backend com o Better Auth, e o workspace é o plugin organization

Status: aceita; o link por email abre mais duas rotas, e convites e papéis são escritos pelo domínio (ADR-0026); em desenvolvimento, entrada sem provedor e duas rotas a mais (ADR-0027)
Data: 2026-10-15
Origem: #9 (decisão do fundador de 2026-10-15, registrada na issue)

## Contexto

O modelo de arquitetura previa o WorkOS AuthKit: página de login hospedada e sessão validada num serviço externo, atrás de uma interface própria. O fundador decidiu trazer o login para o nosso backend, com uma biblioteca aberta, no banco da API. A pessoa entra com Google ou Microsoft; o workspace e o papel dela nele (Owner ou member) também precisam de tabelas.

## Decisão

- O login usa o **Better Auth** (`better-auth`), com o adaptador Drizzle no Postgres da API. Google e Microsoft são provedores OAuth configurados nele; não há página hospedada nem campo de email ou senha.
- O workspace é o **plugin `organization`**, com os nomes do glossário: `organization` vira `workspace`, `member` vira `workspace_member`, e `session.activeOrganizationId` vira `active_workspace_id`. O papel é `owner` ou `member`, garantido por check no banco; o `admin` do plugin não é usado.
- Só `packages/domain/src/adapters/better-auth/` importa a biblioteca. O resto do código fala com a porta `IdentityProvider` (`ports/identity-provider.ts`), sem tipos do Better Auth.
- A API expõe só três rotas de login: `GET /auth/sign-in/:provider`, `GET /auth/callback/:provider` e `POST /auth/sign-out`. As outras rotas que a biblioteca e o plugin teriam (criar, alterar e apagar organização, adicionar membro, email e senha) não são montadas e respondem 404. Criar o workspace passa pela nossa rota `POST /workspaces`.
- `user`, `session`, `account` e `verification` são globais por definição: a pessoa e a sessão existem antes de qualquer workspace. Entram em `GLOBAL_TABLES`. A tabela `workspace` é a raiz: o `id` dela é o workspace.
- O workspace de cada requisição sai da sessão (`active_workspace_id`) e é conferido em `workspace_member` a cada requisição, antes de virar `AuthContext`.
- A sessão fica no Postgres, sem cache em cookie, para o logout valer na hora. O rate limit do login conta no Valkey, por IP (`X-Real-IP`, posto pelo nginx).
- A validação de schema da própria biblioteca fica desligada em produção: ela exige convites e logo do workspace, que vêm em #10. Um teste roda essa validação e fixa a diferença.

## Alternativas rejeitadas

- **WorkOS AuthKit:** serviço pago e externo, página hospedada; a migração para uma solução aberta já estava prevista (DEC-062).
- **Auth.js / Lucia:** Auth.js não traz organizações nem papéis; Lucia foi descontinuado como biblioteca.
- **Tabelas de workspace nossas, fora do plugin:** duplicaria o que o plugin faz (criador vira Owner, workspace ativo na sessão) e ainda teríamos de manter o vínculo com a sessão.
- **Expor todas as rotas da biblioteca:** abriria caminhos de escrita fora da nossa validação e do isolamento por workspace.

## Consequências

- A biblioteca roda dentro da API: atualizações dela são nossas, e o schema precisa acompanhar (o teste de schema avisa).
- Convites, mais de uma pessoa por workspace e SSO corporativo continuam possíveis pelo mesmo plugin, em issues próprias.
- Passa a ser proibido importar `better-auth` fora do adaptador, e a API e a web não podem depender dele.

## Como é conferido

- `only-adapter-imports.unit.test.ts` (domain) varre `apps/`, `packages/`, `scripts/` e `tests/`; a regra `noRestrictedImports` do Biome e `bun run check:deps` barram o import e a dependência.
- `better-auth-identity.adapter.int.test.ts`: login com Google e Microsoft simulados na borda de rede, cookie `HttpOnly`/`SameSite=Lax`/`Secure` só em https, logout, sessão expirada, rate limit e o teste que fixa a diferença de schema.
- `schema.unit.test.ts` confere `GLOBAL_TABLES` e a tabela `workspace`; `auth.routes.int.test.ts` confere que as outras rotas da biblioteca respondem 404.
- O login com as contas reais de Google e Microsoft não tem teste automático: é conferido à mão.

## Quando rever

Se o Better Auth deixar de ser mantido, se precisarmos de SSO (SAML) que o plugin não cubra, ou se o login tiver de atender mais de um serviço.

## Em linguagem simples

As pessoas entram no Ágora com a conta Google ou Microsoft, e o controle disso fica no nosso próprio servidor, com uma biblioteca aberta e gratuita, em vez de um serviço pago de fora. A mesma biblioteca guarda a que workspace cada pessoa pertence e se ela é Owner. O risco é que agora cuidamos da segurança do login nós mesmos; por isso só três caminhos dela ficam abertos e os testes cobrem entrada, saída, sessão vencida e excesso de tentativas.
