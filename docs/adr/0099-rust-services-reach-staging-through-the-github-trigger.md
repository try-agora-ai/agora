# ADR-0099: Core e Credentials chegam ao staging pelo mesmo gatilho do GitHub dos outros serviços

Status: aceita (2026-11-05)
Data: 2026-11-05
Origem: #600

## Contexto

`core` e `credentials` foram desligados do GitHub na #256 por dois motivos: o build do Railway parte da raiz do repositório, e o `id` das cache mounts precisa trazer o id do serviço, o que acoplaria o Dockerfile ao fornecedor (ADR-0021). O upload manual que os substituiu falhou em silêncio: o envio com `--path-as-root` não tem caminho `rust/…`, o `watchPatterns: ['rust/**']` não casa, o deploy termina `SKIPPED`, e o `--detach` esconde isso. O cofre ficou 7 dias atrás da API, e o resultado foi um 500 em Tools. O GitHub Actions está suspenso.

## Decisão

- `core` e `credentials` usam o gatilho do GitHub na `development`, como `api` e `web`, com Root Directory `rust` e o `dockerfilePath` que já têm (`crates/<serviço>/Dockerfile`), mudança só no ambiente `staging`.
- Os Dockerfiles do Rust não têm cache mount. Sem ela não há id para escrever, e o mesmo arquivo serve em qualquer builder.
- O `watchPatterns` continua `rust/**`: os dois serviços reconstroem a cada mudança em `rust/`, e nunca veem árvores diferentes por um filtro mais fino.
- O envio manual passa a ter a forma do repositório (`rust/…` no pacote), e por isso casa com o mesmo `watchPatterns` e usa o mesmo Root Directory. Ele fica em `scripts/staging-rust.mjs`, que aguarda o estado final e sai com erro em `SKIPPED`, `FAILED`, `CRASHED`, `REMOVED` ou no tempo limite. O ambiente é um literal no script (ADR-0087).
- A divergência é medida comparando a árvore `rust/` do que roda com a da `development`, em `scripts/staging-rust.mjs drift`.

## Alternativas rejeitadas

- **Imagem no GHCR (opção a da #600):** serve para qualquer nuvem, mas exige um publicador. O Actions está suspenso, e um job local para na máquina do fundador; o serviço também passaria a depender de credencial de registry. Reabre quando o CI dedicado existir.
- **Dockerfile do fornecedor fora de `apps/` e `packages/` (opção b):** resolve o id, mas o contexto na raiz esbarra no `.dockerignore`, que deixa `rust/` de fora, e mantém dois Dockerfiles por serviço.
- **Poller local que chama o script:** nada muda no Railway, mas a entrega fica presa à máquina ligada, e os outros serviços não dependem disso.
- **Marcador `rust/deploy-marker` no pacote enviado:** contorna o filtro sem mudar configuração, mas o envio segue com forma diferente do GitHub, e a causa continua lá.
- **Tirar o `watchPatterns`:** cada merge reconstruiria os dois serviços Rust, inclusive os que só mudam a web.

## Consequências

- Cada build de imagem Rust baixa de novo as dependências, aqui e no fornecedor. O custo é o download: o `target` já não era compartilhado (#504).
- O gatilho não garante ordem entre serviços. Um merge que muda `rust/` e `apps/` builda tudo em paralelo, e o Rust costuma terminar depois. Mudança que quebra contrato entre eles vai em dois pull requests, o Rust primeiro.
- Rollback pela plataforma não atravessa migration: as imagens antigas recusam a partida diante de migrations que não conhecem (inferido da verificação do sqlx, não ensaiado). O caminho é publicar correção adiante.
- `scripts/` passa a ter um arquivo que nomeia o fornecedor, além da guarda de `scripts/agent-hooks/`. O ADR-0021 lista `scripts/` na busca por revisão; esta é a exceção, e `apps/`, `packages/` e `rust/` seguem sem o nome.
- A configuração do gatilho e do Root Directory não é versionável: mora no Railway e em `docs/staging.md`.

## Como é conferido

- `scripts/staging-rust.test.mjs` confere o estado final, a forma do envio, o ambiente literal e a divergência, com um substituto da CLI.
- **Provado em staging em 2026-11-05:** `staging-rust.mjs deploy` de `credentials` e `core`, com Root Directory `rust`, terminou `SUCCESS` e exit 0. Sem o Root Directory, o mesmo comando terminou `FAILED` e saiu com erro.
- **Ainda não provado:** o gatilho, que fica para depois do merge (`docs/staging.md`, "Core e Credentials"). O critério de aceite da #600 fica aberto até lá.
- Que os Dockerfiles do Rust não citem o fornecedor: só revisão.

## Quando rever

- O CI dedicado existir e a produção precisar da mesma imagem do staging: a opção a volta à mesa.
- O tempo de build do Rust no fornecedor passar a atrasar o QA por causa do download de dependências.
