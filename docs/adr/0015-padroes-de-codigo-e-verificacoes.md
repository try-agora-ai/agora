# ADR-0015: Os padrões de código são impostos por verificações que falham, e o código é escrito em inglês

Status: aceita; skills podem ser em inglês ou português (ADR-0018); o catálogo de versões passou para `workspaces.catalog` do `package.json`, sem modo estrito, que o `check:deps` cobre, e os comandos são `bun run <script>` (ADR-0019); parte de "O que os checks não barram" passou a ser barrada pelos checks (ADR-0039); verificações de conformidade WCAG retiradas antes do lançamento (ADR-0089); cada job do CI tem um orçamento de tempo e falha acima dele (#1090); o e2e da suíte completa tem orçamento por shard (#1086); o tempo que a API não deixa medir vira aviso, não falha, e o plano não segura os testes pelo próprio orçamento (#1362)
Data: 2026-10-11
Origem: #41 (pedido do fundador, antes do primeiro código de produto)

## Contexto

Quem escreve o código é, na maior parte, um agente. Os defeitos medidos nesse tipo de código são conhecidos: teste enfraquecido para passar, pacote inventado, código duplicado ou morto, erro engolido, escopo inflado. Regra só escrita é esquecida; regra que quebra o CI é cumprida (ADR-0008). O repositório ainda é pequeno, então o código existente pode nascer dentro do padrão. Este ADR completa o ADR-0008, que deixava em aberto a fronteira entre módulos do domínio e o teste de `scripts/check-deps.mjs`.

## Decisão

- **Idioma.** Em inglês: código, nomes de arquivos, funções e variáveis, comentários, mensagens de erro e de lint, nomes de teste, saída de scripts, textos de interface, mensagens de commit e títulos de pull request. Em português, com termos técnicos em inglês: issues, descrições de pull request, ADRs, skills, `AGENTS.md`, README e demais documentos. Exceção: arquivo de migration já aplicado (`packages/domain/migrations/*.sql`) não é traduzido nem tocado, porque o aplicador recusa arquivo alterado depois de aplicado (ADR-0003); o `0000_init.sql` fica com os comentários em português, e migration nova nasce em inglês.
- **Tudo falha.** Não existe regra em modo de aviso: o lint roda com `--error-on-warnings`.
- **Tipos e erros.** Proibidos: `any` explícito; conversão de tipo forçada (`as`, exceto `as const`, e `!`); bloco vazio, inclusive `catch`, e `catch` cujo corpo é só um comentário; promise solta. A máquina não enxerga todos os casos: o alcance de cada regra está em "O que os checks não barram".
- **Configuração.** `process.env` só é lido em `apps/*/src/config.ts`, `apps/web/vite.config.ts`, `tests/config.ts` e `scripts/`. Importar `node:process` é proibido em todo o repositório: usa-se o `process` global, que é o que a regra enxerga.
- **Fronteiras.** Um módulo de `packages/domain/src/modules/<a>` só importa outro pelo `index.ts` dele; `platform/` e `ports/` não importam módulos. Sem ciclo de import e sem dependência não declarada.
- **Código morto.** Arquivo, export e dependência sem uso falham. Vale para tudo, inclusive a API pública dos pacotes (decisão do fundador no #41): nada é exportado "para depois"; o item público nasce no pull request em que ganha o primeiro uso.
- **Testes protegidos.** Apagar arquivo de teste (`*.test.*` e `*.spec.*`), remover caso de teste ou reduzir asserções falha, salvo com a linha `Testes alterados: <motivo>` na descrição do pull request. Teste desligado não tem exceção: `it.todo`, `skipIf`, `runIf`, `fails`, `fixme`, `xit` e as opções `skip` e `todo` do `node:test` falham sempre, como o `.skip` e o `.only`.
- **Linha de justificativa.** `Testes alterados:` e `Dependência nova:` só valem à vista de quem lê a página do pull request: fora de comentário HTML, no começo da linha (pode ser item de lista) e com um motivo de pelo menos três palavras que não sejam enchimento ("ajuste necessário" não vale).
- **Dependência nova.** Acrescentar dependência a qualquer `package.json` falha, salvo com uma linha `Dependência nova: <pacote> — <motivo>` por pacote.
- **Versões num lugar só.** Toda versão fica no catálogo de `pnpm-workspace.yaml` (`catalogMode: strict`); o `package.json` escreve `catalog:`.
- **Banco.** Nomes em `snake_case`, tabela no singular, `id` e `created_at` em toda tabela, `workspace_id` em toda tabela de domínio, datas sempre `timestamptz`.
- **Commits e títulos de pull request.** `<tipo>: <assunto>`, com um dos dez tipos `feat`, `fix`, `docs`, `chore`, `test`, `refactor`, `ci`, `perf`, `build` ou `revert`, e assunto em inglês, no imperativo, sem ponto final. O assunto que o `git revert` e o botão Revert do GitHub escrevem (`Revert "…"`) é aceito como está. Todos os commits de todo pull request aberto são conferidos, sem corte por data; os commits que já estavam na `main` antes desta decisão não são reescritos nem voltam a ser conferidos, porque não fazem parte de nenhum pull request.
- **Arquivos da verificação automática em inglês** (decisão do fundador no #41): nomes de workflows, de jobs e de passos e comentários de `.github/workflows/`, e comentários de `.env.example`, `compose.yaml` e `docker/`.
- **Comentários.** Comenta-se o porquê, a invariante e o que parece erro mas é de propósito, citando a decisão. Não se comenta o que o código já diz nem a história da mudança, e não fica código desativado em comentário.
- **Orçamento de tempo do CI (#1090).** Cada job do portão de merge (`ci.yml` e `pr-format.yml`) tem um orçamento, comparado ao milissegundo: o último passo falha o job quando, do início até ele, o job passou do orçamento, e o último job do workflow falha a execução quando a duração inteira de um job, com a limpeza e o cache salvos depois do último passo, passou dele. Os orçamentos: estático (lint, checks estáticos, audit, plano, modelo de arquitetura e formato do pull request) 1 min, typecheck 1 min, shard de teste (inclusive `test:scripts`, os leitores e o build) 2 min, Rust 3 min, cada grupo de imagens 4 min, shard de e2e 5 min. Por decisão do fundador no #1090, o job que não cabe no seu orçamento sai do pull request e roda só na suíte completa do push na `development`, com o limite medido mais folga: shard de teste 5 min, Rust 5 min, e2e 25 min (ADR-0130, emenda do #1090). Com o e2e em 4 shards (#1086), cada shard tem 12 min: cerca de 4,5 min de preparo da stack mais até 250 s de jornadas medidas, com folga; o número é estimado e se confere na primeira execução em push na `development` depois do merge do #1086. Job lento falha; não se ganha tempo com retry, teste pulado nem orçamento maior. O `timeout-minutes` fica dois minutos acima do orçamento e só para um job travado. Quando a API do Actions não lista o job a tempo ou não devolve os jobs da execução, o tempo não foi medido: o passo escreve um aviso no log e no resumo do job e termina sem falhar, porque o orçamento só reprova o que mediu (#1362). O passo de orçamento do job `Plan` não falha o job, para nunca pular os jobs de teste que esperam por ele; o orçamento do plano continua valendo pelo último job, que reprova a execução, depois que os testes rodaram, quando o passo do plano o mediu acima do orçamento (mesmo que a nova leitura da API falhe) ou quando a duração inteira dele passou do orçamento (#1362).
- **Rust.** `rustfmt`, `clippy` com avisos como erro, e `unwrap` e `expect` negados fora de teste.
- **Exceções.** Código de terceiros copiado (`apps/web/src/components/ui` e o que o `biome.json` já excluía) fica fora de tudo. `experiments/` é código de investigação, com lockfile próprio e fora do workspace: passa pelo formatador e pelo lint, menos três regras, desligadas só lá (decisão do fundador no #41): a de `as`, a de bloco vazio (com a extensão para `catch` só com comentário) e a de `process.env`. Fica também fora de código morto, fronteiras e catálogo. O motivo: ele registra o que uma investigação mediu e não vira dependência do produto; reescrevê-lo para caber nas regras mudaria a evidência. As demais regras, inclusive a de teste desligado e a de `node:process`, valem lá.
- **Exceção de foco no código (#466).** Aprovada pelo fundador em 2026-10-28: um único `biome-ignore lint/a11y/noNoninteractiveTabindex` na região rolável de código de `apps/web/src/components/agora/message-markdown.tsx`, no elemento `fieldset` com papel acessível `group` (implícito; sem criar landmark repetido, correção autorizada pelo fundador na rodada 1 do PR #578), `aria-label="Code"` e `tabIndex={0}`. O foco permite alcançar a região pelo Tab e rolar o código pelas setas, atendendo à WCAG 2.1.1 e à regra `scrollable-region-focusable` do axe. O teste “a fenced code block is a focusable group named Code”, em `message-markdown.test.tsx`, falha se a região perder o `tabIndex={0}`. A autorização não abrange outras supressões nem mudanças na configuração do Biome.

## Alternativas rejeitadas

- **Limite numérico de linhas por arquivo ou função:** não há evidência de que ajude; o revisor aponta a forma (`docs/REVIEW.md`).
- **Comentário obrigatório por função:** gera comentário que repete o código.
- **Cobertura mínima em porcentagem:** mede linha executada, não defeito pego; o revisor muta a implementação.
- **Modo de aviso para regra nova:** aviso se acumula e ninguém lê.
- **Detectar idioma por máquina:** falso positivo recorrente (nomes próprios, termos do produto). Fica como regra e na revisão.
- **Fronteira entre módulos por `noRestrictedImports`:** o Biome compara o texto do import, não o arquivo que ele resolve; `../../x` escapa. Um script pequeno resolve o caminho.
- **dependency-cruiser, commitlint:** uma dependência a mais para o que um script de poucas linhas, com teste, faz.
- **Código copiado medido por ferramenta (jscpd e similares):** fica para quando houver código de produto suficiente para calibrar.

## Consequências

- Um pull request falha por motivos que antes passavam; a mensagem de cada check diz o que fazer.
- Tirar um teste ou acrescentar um pacote continua possível, mas fica escrito na descrição, à vista do fundador.
- Três das regras de lint (`as`, promise solta, promise mal usada) estão no grupo `nursery` do Biome: podem mudar de nome ou de comportamento numa atualização.
- Um export público só existe enquanto é usado: quem precisa de um tipo do domínio acrescenta o export no mesmo pull request.
- Os checks valem para todo pull request aberto, mas nada trava o merge: o plano atual do GitHub não permite proteger a branch. A regra "só se faz merge com a verificação verde" é disciplina (`AGENTS.md`).

### O que os checks não barram

Medido na revisão independente do #41. Tudo o que está aqui é conferido pelo revisor (`docs/REVIEW.md`), não pela máquina.

- **`any` implícito.** `const u: User = JSON.parse(t)`, função genérica `parse<T>()`, type guard que mente e `@ts-expect-error` passam.
- **Erro engolido.** `catch { void 0 }` e `.catch(() => undefined)` passam. O check só vê o `catch` vazio e o que só tem comentário.
- **Promise solta de biblioteca.** O Biome só reconhece promise de código nosso e de globais (`fetch`, `Promise.resolve`). Passam sem aviso: consulta Drizzle sem `await` (ela simplesmente não roda), `readFile()` de `node:fs/promises`, `app.request()` do Hono, `setTimeout(fnAssíncrona)` e `void` diante de uma promise.
- **`process.env` por apelido.** `const p = process; p.env.X`, `process[chave]` e `import.meta.env` na web passam.
- **Fronteiras.** `scripts/check-boundaries.mjs` casa texto: escapam `import()` com crase, import de várias linhas com apóstrofo ou `;` num comentário, reexport por arquivo fora de `modules/` e módulo importando `adapters/`. O mesmo vale para o import relativo que cai em outro pacote, barrado desde o #30: `import()` com crase e `require()` escapam.
- **Código morto.** Dependência sem uso nem sempre é acusada pelo knip (`jsdom` em `apps/api` e `esbuild` em `apps/web` passaram no teste da revisão).
- **Teste enfraquecido sem mudar a contagem.** Trocar `toThrow` por `toBeDefined`, pôr `return` antes do `expect`, tirar uma linha de uma tabela de `it.each` e pular o teste em tempo de execução (`ctx.skip()`) passam.
- **Motivo falso.** A linha de justificativa precisa existir, estar visível e ter três palavras; se o motivo é verdadeiro, só a leitura diz.
- **Exceção do teste de mutação.** `bun run test:mutation:changed` confere a forma de `// Stryker disable next-line <mutator>: <motivo>` e que há mutante na linha; se o motivo é verdadeiro e se todas as substituições daquele mutator são equivalentes, só a leitura diz (ADR-0075).
- **Troca de pacote sem declarar.** `zod: npm:outro-pacote@…` no catálogo, `overrides` em `pnpm-workspace.yaml` e `npx -y` num script não são vistos como dependência nova.
- **Automação.** Pull request aberto por conta de automação é dispensado dos checks de descrição, de testes, de dependências e de commits.
- **Banco.** As colunas obrigatórias são conferidas só pelo nome: `created_at` como `text`, `workspace_id` anulável e `id` sem chave passam. Plural irregular (`people`) passa; nomes como `series` são acusados por engano, e a mensagem diz como liberar.
- **Commits.** Assunto sem sentido (`chore: x`) ou em português passa: a máquina confere a forma.
- **Rust.** `#[allow(clippy::unwrap_used)]` e crate sem `[lints] workspace = true` escapam.
- **Ponteiros dos documentos.** `bun run check:docs` só lê o link relativo: um caminho escrito entre crases (`docs/REVIEW.md`), a âncora depois de `#`, o script de `bun run --filter <pacote>` e a skill citada sem a palavra "skill" antes passam sem conferência. As skills instaladas não são lidas.
- **Os próprios checks.** Um pull request pode afrouxar `scripts/check-*.mjs`, `biome.json`, `knip.json` ou um workflow e passar por causa disso.

## Como é conferido

| Regra | Check |
| --- | --- |
| Sem `any`, sem `as`, sem `!`, sem bloco vazio, sem promise solta | `pnpm lint`: `noExplicitAny`, `noUnsafeTypeAssertion`, `noNonNullAssertion`, `noEmptyBlockStatements`, `noFloatingPromises`, `noMisusedPromises` |
| `catch` só com comentário; teste desligado (`todo`, `skipIf`, `runIf`, `fails`, `fixme`, `xit`, opções `skip` e `todo`) | `pnpm check:patterns` (`scripts/check-code-patterns.mjs`, com teste). `.skip` e `.only`: `pnpm lint` (`noSkippedTests`, `noFocusedTests`) |
| `process.env` só na configuração; sem import de `node:process` | `pnpm lint`: `noProcessEnv`, com as exceções em `overrides` do `biome.json`, e `noRestrictedImports` |
| Sem ciclo e sem dependência não declarada | `pnpm lint`: `noImportCycles`, `noUndeclaredDependencies` |
| Nada em modo de aviso | `pnpm lint` roda `biome ci --error-on-warnings` |
| Fronteira entre módulos do domínio; import relativo que cai em outro pacote | `pnpm check:boundaries` (`scripts/check-boundaries.mjs`, com teste) |
| Fronteiras entre pacotes (lista de permissão por pacote e por campo, `devDependencies` inclusive) e catálogo de versões | `pnpm check:deps` (`scripts/check-deps.mjs`, com teste) |
| Código morto | `pnpm check:unused` (knip, `knip.json`) |
| Padrões de banco | `packages/domain/src/schema.unit.test.ts`, que lê o schema do Drizzle |
| Testes protegidos e linha `Testes alterados:` | `scripts/check-test-protection.mjs`, no workflow "Pull request format" |
| Dependência nova e linha `Dependência nova:` | `scripts/check-new-deps.mjs`, no mesmo workflow |
| Formato de commits e do título | `scripts/check-commits.mjs`, no mesmo workflow |
| Tamanho do `AGENTS.md` da raiz (100 linhas e 1.500 palavras) | `pnpm check:agents` (`scripts/check-agents-md.mjs`, com teste) |
| Tokens, fontes e escala tipográfica do `index.css` iguais às variáveis da biblioteca do pen.dev (ADR-0028), e nenhum tamanho ou altura de linha literal nos componentes da web (#225) | `bun run check:tokens` (`scripts/check-tokens.mjs`, com teste) |
| Toda leitura `GET` nova do cliente da web roteirizada pelas APIs falsas das jornadas ou listada como não lida por elas (#1430) | `bun run check:fake-api-reads` (`scripts/check-fake-api-reads.mjs`, com teste) |
| Ponteiros dos documentos lidos por agentes (link relativo, `bun run <script>`, skill e ADR citados) e os três índices (mapa de `docs/README.md`, índice dos ADRs, catálogo das skills) | `bun run check:docs` (`scripts/check-docs.mjs`, com teste) |
| Sem vulnerabilidade alta ou crítica no que vai para produção | `bun audit --prod --audit-level=high`, passo do job "Lint, types, tests and build" do CI. Fica fora do `bun run verify` porque consulta o registro de pacotes pela rede (#32) |
| Migration aplicada não muda | o aplicador recusa (`packages/domain/src/platform/db/migrate.ts`, coberto por `migrate.int.test.ts`) |
| Rust | job "Rust (fmt, clippy and tests)" do CI, `rust/Cargo.toml` (`[workspace.lints]`), `rust/clippy.toml`, `rust/rustfmt.toml`. **Nunca executado no CI:** ainda não há crate, e o job só roda os comandos quando houver um |
| Orçamento de tempo de cada job do CI | último passo de cada job do `ci.yml` e do `pr-format.yml`, "Time budget (<n> min)" (`scripts/ci-budget.mjs`, com teste): lê os passos do job pela API do Actions e falha o job acima do orçamento, listando os passos mais lentos. O job "Time budgets", último de cada workflow, mede a duração inteira de cada job, com o que roda depois do último passo, e falha a execução acima do orçamento; ele mesmo, que nada mede depois, tem o `timeout-minutes` de 1 min de um job estático. Os orçamentos dos jobs de matriz ficam em `scripts/ci-matrix.mjs`; os demais, no `ci.yml`. `scripts/ci-budget.test.mjs` falha se um job perde o passo, se um orçamento muda ou se o último job deixa de esperar os outros |
| Idioma, comentários, tamanho e forma, escopo, e tudo de "O que os checks não barram" | só revisão, pelo roteiro de `docs/REVIEW.md` |

O lint e os checks `check:deps`, `check:boundaries`, `check:unused`, `check:patterns`, `check:glossary`, `check:agents`, `check:tokens` e `check:docs` rodam em `pnpm verify` e no CI (job "Lint, types, tests and build"). Os que leem a descrição, os commits e as branches rodam só no pull request (job "Branches, description, tests, dependencies and commits"), sobre o commit do próprio pull request comparado com o ponto em que ele saiu da branch de destino, para não acusar o que outro pull request já levou para lá. Antes de abrir, `pnpm check:pr <arquivo>` roda todos.

## Quando rever

- Uma regra gera falso positivo pela terceira vez: reescreve-se a regra, não se cria exceção por arquivo.
- `pnpm verify` passa de um minuto por causa dos checks novos.
- O Biome promove ou remove uma das regras `nursery`.
- Entra o primeiro crate Rust: confere-se o que aqui foi escrito sem executar.

## Em linguagem simples

Combinamos como o código deve ser escrito e pusemos programas para conferir isso sozinhos a cada mudança. Se alguém, pessoa ou agente, tentar apagar ou desligar um teste, incluir um pacote novo sem avisar, esconder um erro ou deixar código sem uso, a mudança é recusada com uma mensagem que diz como consertar. Os programas não pegam tudo: a lista do que escapa está escrita neste documento e é conferida por um revisor. O código passa a ser todo em inglês; as conversas e os documentos continuam em português. O custo é que algumas mudanças legítimas pedem uma linha de justificativa a mais, que você lê na descrição. O risco é uma regra reclamar sem razão; quando isso se repetir, a regra é corrigida, não desligada.
