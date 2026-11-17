# ADR-0019: O Bun instala as dependências e empacota a imagem da API; o Node 24 continua o runtime

Status: aceita
Data: 2026-10-15
Origem: #73 (decisão do fundador em 2026-10-15, com base na revisão da stack para o ecossistema Bun)
Substitui: ADR-0006

## Contexto

O fundador quer levar o repositório para o ecossistema do Bun em fases. O runtime não pode ir junto agora: o SDK do Temporal declara o Bun experimental (sem stack trace dos workflows, global `Temporal` com o relógio real dentro do sandbox), e a telemetria do ADR-0014 não instrumenta HTTP nem `fetch` no Bun. O gerenciador de pacotes e o bundler não têm essa restrição: na prova, `bun install` migrou o lockfile, os workspaces e o catálogo com as mesmas versões, e `bun build --target=node` gerou o bundle da API rodando em Node.

## Decisão

- Um repositório, `agora`, com todos os serviços. TypeScript em workspaces do Bun (`workspaces.packages` do `package.json` da raiz: `apps/*` e `packages/*`); Rust num workspace Cargo separado, em `rust/`. Nenhum dos dois gerencia o outro.
- O Bun é o gerenciador de pacotes, na versão fixada em `packageManager` do `package.json` (hoje `bun@1.4.3`), só estável, nunca canary. O lockfile é o `bun.lock`.
- Toda versão fica no catálogo `workspaces.catalog` do `package.json` da raiz; o `package.json` de cada pacote escreve `catalog:` ou `workspace:*`.
- Nenhuma dependência roda script de instalação: `trustedDependencies` é uma lista vazia. Sem o campo, o Bun roda os scripts dos pacotes da lista de confiança dele (o esbuild entre eles).
- O bundle da imagem da API é do `bun build --target=node`. As imagens instalam com o Bun e rodam em `node:24-alpine`; a imagem final não tem Bun.
- O Node 24 continua executando tudo: API, worker, testes, scripts e as ferramentas (Vite, Vitest, Biome, knip). A exceção é a checagem de tipos, que é do `bun check` (emenda da #1091). Script do `package.json` roda com `bun run <script>`, e `bun run` respeita o `#!/usr/bin/env node` de cada ferramenta; `bun --bun` não é usado.
- Os pacotes internos continuam sem passo de compilação (cada um exporta os `.ts` pelo campo `exports`), sem Turborepo ou Nx e sem project references.
- Onde os ADRs anteriores dizem `pnpm <script>`, leia-se `bun run <script>`; onde dizem `pnpm-workspace.yaml`, leia-se o `package.json` da raiz. As decisões deles não mudam.

## Emenda (#1091): o `bun check` faz a checagem de tipos

Data: 2026-11-17. Spike do CI rápido (#1091).

- **`bun check` no lugar do `tsc`** no `typecheck` de cada pacote, no `typecheck` da raiz (`tests` e `e2e`) e no `pre-push` do ADR-0087. É a única ferramenta que o Bun executa; o resto continua no Node. Onde o ADR-0087 diz `tsc`, leia-se `bun check`.
- **Diagnósticos idênticos.** Os dois rodaram nos 9 projetos (`tests`, `e2e`, `apps/api`, `apps/web`, `apps/connectors`, `apps/run-worker`, `packages/contracts`, `packages/domain`, `packages/telemetry`), com `tsc --noEmit -p <projeto> --pretty false` e `bun check -p <projeto> --no-pretty --all`, comparando as linhas `error TS…` de cada um. Na árvore limpa, zero erros nos dois. Com 14 erros semeados em 7 arquivos, que somam 40 diagnósticos em 8 projetos (atribuição, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`, `noFallthroughCasesInSwitch`, `noUnusedLocals` e `noUnusedParameters`, `any` implícito, `@ts-expect-error` sem uso, módulo inexistente, prop de JSX, erro em arquivo importado de outro pacote), as listas e os códigos de saída foram iguais linha a linha, sem nenhum diagnóstico só de um lado.
- **Tempos** (máquina de 16 núcleos, TypeScript 7.0.2, Bun 1.4.3, mediana de 5 rodadas alternadas, em ms):

  | Projeto | `tsc` | `bun check` |
  | --- | --- | --- |
  | `tests` | 4345 | 1704 |
  | `e2e` | 4704 | 1680 |
  | `apps/api` | 7498 | 3311 |
  | `apps/web` | 8240 | 4059 |
  | `apps/connectors` | 3196 | 1004 |
  | `apps/run-worker` | 3645 | 1298 |
  | `packages/contracts` | 752 | 284 |
  | `packages/domain` | 4487 | 1500 |
  | `packages/telemetry` | 260 | 130 |

  Os 9 lado a lado, como no `pre-push`: 10,9 s contra 5,5 s (mediana de 7); presos a 4 núcleos (`taskset -c 0-3`), 31,7 s contra 16,4 s (mediana de 5), o que põe o `pre-push` de uma mudança nos contratos abaixo dos 30 s mesmo numa máquina menor. O `bun run typecheck` inteiro: 13,3 s contra 6,7 s (mediana de 5).
- **A versão do checker vem do Bun**, não do `typescript` do catálogo, que continua instalado para o editor e as ferramentas. Quem sobe o Bun ou o TypeScript roda a comparação de novo e registra o resultado no pull request.

Alternativas rejeitadas nesta emenda:

- **Manter o `tsc`:** dá o mesmo resultado no dobro do tempo.
- **`bun check` só no CI e `tsc` no `pre-push`, ou o contrário:** dois checkers são duas chances de discordar, e o ganho vale nos dois lugares.

## Alternativas rejeitadas

- **Ficar no pnpm:** funciona, e o ganho medido é pequeno (`verify` de 13 s; instalação limpa com cache de 0,3 s para 0,1 s). O fundador escolheu a direção Bun; esta fase é a de menor risco e se desfaz trocando o lockfile.
- **Bun também como runtime:** o worker do Temporal no Bun é experimental, e a API perderia a telemetria do ADR-0014. Fica para quando houver prova nova.
- **npm workspaces:** instalação permissiva, que deixa passar dependência não declarada. O Bun usa o layout isolado (`node_modules/.bun`), como o pnpm.
- **Manter o esbuild só para o bundle:** uma dependência e um arquivo de build a mais, para fazer o que o `bun build` faz sem o remendo de `createRequire` que o `pg` exigia.
- **A imagem `oven/bun` no estágio de build:** nela, `node` é o próprio Bun, e o Vite da web rodaria fora do Node. O estágio de build é `node:24-alpine` com o binário do Bun copiado.

## Consequências

- O Bun não tem modo estrito de catálogo: `bun add` escreve a versão no `package.json` do pacote. Quem barra é o `check:deps`.
- O Bun não confere o `engines` (o pnpm também não recusava outra versão do Node; ADR-0001). O `check:node` continua sendo a trava.
- Quem trabalha no repositório precisa do Bun instalado, além do Node; o CI e a nuvem instalam os dois.
- A versão do Bun aparece em três lugares: `packageManager`, a tag `oven/bun` dos Dockerfiles e o padrão de `scripts/cloud/setup.sh`.
- Os experimentos com lockfile próprio (`experiments/`) continuam no pnpm, fora do workspace.
- Fica proibido: `pnpm-workspace.yaml` ou `pnpm-lock.yaml` na raiz; nome em `trustedDependencies` sem ADR; `bun --bun` em script.

## Como é conferido

- `scripts/check-deps.mjs` (com teste): toda dependência aponta para o catálogo do `package.json` ou para o workspace, o catálogo não tem entrada sem uso e `trustedDependencies` é uma lista vazia.
- O CI instala com `oven-sh/setup-bun` na versão de `packageManager` e `bun install --frozen-lockfile`, e roda a verificação em Node, a partir do `.nvmrc`.
- `scripts/smoke-images.sh`, no CI, constrói as imagens com o bundle do Bun e confere que sobem em Node.
- As três cópias da versão do Bun, "sem `bun --bun`" e "sem `pnpm-workspace.yaml`": só revisão.

## Quando rever

- `bun lint` e `bun fmt` saem numa versão estável: spike de troca do Biome (ADR-0008).
- A telemetria do ADR-0014 é provada em Bun: rever o runtime da API.
- O SDK do Temporal declara o Bun estável: rever o runtime do worker.
- Uma versão do Bun quebra a instalação ou o bundle e não há correção em uma semana: voltar ao pnpm.
- O `bun check` aponta um diagnóstico diferente do `tsc` na mesma versão do TypeScript: voltar ao `tsc` até a correção.

## Em linguagem simples

O Bun passa a baixar as bibliotecas do projeto e a montar o pacote do servidor que vai para produção. Quem executa o servidor, os testes e os agentes continua sendo o Node, como antes. Para o usuário do Ágora nada muda. O ganho de velocidade é pequeno; o motivo é entrar no ecossistema do Bun pela parte que tem menos risco e se desfaz fácil. O risco é uma versão nova do Bun quebrar a instalação, o que o CI acusa antes de chegar a produção.
