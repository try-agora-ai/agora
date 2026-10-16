# ADR-0027: Em desenvolvimento, a pessoa entra sem OAuth por um adaptador de identidade próprio, que a produção recusa

Status: proposta
Data: 2026-10-15
Origem: #133

## Contexto

O login é só com Google ou Microsoft (ADR-0020). Sem clientes OAuth reais ninguém entra no app local: nem o fundador para ver uma tela, nem os agentes para conferir a tela antes do pull request. A entrada sem provedor não pode existir em produção, e o resto do código não deve saber que ela existe.

## Decisão

- A porta `IdentityProvider` ganha uma capacidade opcional, `directSignIn` (listar pessoas, entrar como uma, criar pessoa, pôr pessoa num workspace). Quem a usa não sabe por que ela existe.
- Só `createDevIdentity` (`adapters/better-auth/dev-identity.ts`) a oferece. Ele estende a mesma instância do Better Auth com um endpoint próprio que abre a sessão como no fim de um login OAuth: o cookie, a sessão no Postgres e o workspace ativo são os de produção.
- A API escolhe esse adaptador só com `DEV_SIGN_IN=true` **e** `NODE_ENV=development`. Qualquer outra combinação com `DEV_SIGN_IN=true` impede a partida; como `NODE_ENV` vale `production` quando falta, esquecer a variável também recusa. A imagem da API define `NODE_ENV=production`.
- Com o adaptador ligado, a API loga um aviso ao subir e responde a duas rotas a mais: `GET /auth/people` e `GET /auth/sign-in-as/:userId`. Sem ele, as duas respondem 404 antes de qualquer validação, como uma rota que não existe; em produção continuam só as rotas de ADR-0020 e ADR-0026.
- A web só pergunta pelas pessoas num build de desenvolvimento (`import.meta.env.DEV`) e só mostra "Sign in as…" se a API responder a lista.
- Os dados de exemplo (`bun run db:seed`, que o `bun run dev` roda com `DEV_SIGN_IN=true`) passam pelos mesmos casos de uso da web e ficam fora do bundle da imagem.

## Alternativas rejeitadas

- **Provedor OAuth falso (um servidor local que imita o Google):** exigiria outro processo e trocaria endereços do provedor por configuração, um caminho a mais que poderia escapar para produção.
- **Email e senha só em desenvolvimento:** liga um método de login inteiro da biblioteca, com rotas e tabelas, para resolver um atalho local.
- **Plugin `test-utils` do Better Auth:** monta o cookie à mão e o próprio projeto recomenda mantê-lo fora da configuração que roda; o endpoint próprio usa o `setSessionCookie` da biblioteca.
- **Um `if (dev)` nas rotas e nos casos de uso:** espalharia o conhecimento do ambiente pelo código; a capacidade opcional na porta deixa a escolha num lugar só.

## Consequências

- Agentes e o fundador entram no app local sem credenciais e veem dois workspaces com pessoas e Rooms.
- A porta tem um membro que a produção nunca preenche; toda rota que o usa responde 404 sem ele.
- Passa a ser proibido referenciar o adaptador de desenvolvimento fora dele, de `packages/domain/src/index.ts`, `packages/domain/src/testing/deps.ts` e `apps/api/src/deps.ts`.

## Como é conferido

- `config.unit.test.ts` e `production-guard.int.test.ts` (api): a configuração e o processo da API recusam `DEV_SIGN_IN=true` fora de `NODE_ENV=development`, e a imagem roda com `NODE_ENV=production` sem `DEV_SIGN_IN`.
- `direct-sign-in.routes.int.test.ts` (api): as duas rotas com e sem o adaptador. `dev-identity.adapter.int.test.ts` (domain): sessão, lista e aviso no log.
- `only-adapter-imports.unit.test.ts` (domain): quem conhece o adaptador de desenvolvimento.
- `sample-data.int.test.ts` (api): os dados de exemplo e o 404 entre os dois workspaces. `App.test.tsx` (web): "Sign in as…".

## Quando rever

Se for preciso entrar sem provedor num ambiente compartilhado (staging), ou se a porta ganhar outra capacidade opcional e o padrão precisar de nome próprio.

## Em linguagem simples

Na máquina de quem desenvolve, dá para entrar no Ágora escolhendo uma pessoa de exemplo, sem conta Google ou Microsoft. Isso serve para ver telas e conferir que um workspace não enxerga o outro. Em produção, o servidor se recusa a ligar com essa opção, e um teste prova isso a cada pull request.
