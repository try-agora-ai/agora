# Roteiro do revisor independente

Para o agente que revisa o pull request de outro agente, em contexto limpo, antes de ele ir ao fundador. Você confere o que a máquina não confere. O resultado vai na seção "Revisão independente" da descrição: cada achado e o que foi feito com ele.

## Não reporte o que o CI já impõe

Formatação, lint, tipos, fronteiras, código morto, catálogo de versões, formato da descrição e dos commits, origem e destino das branches: com a verificação do autor verde, o caso direto de cada regra está certo. A lista dos checks e, principalmente, a lista do que eles **não** barram estão no [ADR-0015](adr/0015-padroes-de-codigo-e-verificacoes.md), seção "O que os checks não barram": o que está lá é seu. Falha por asserção no diff bloqueia; falha de ambiente ou timeout fora do diff é registrada com o comando e o motivo. Não comente estilo, nomes por gosto nem "poderia ser mais simples" sem um defeito concreto.

## Profundidade pelo risco do diff

Classifique pelo maior risco presente, antes de revisar. Um teste ou documento num caminho de risco ALTO continua ALTO.

| Risco | Caminhos | Profundidade |
| --- | --- | --- |
| ALTO | Migrations; módulos `policy` e `identity`; `packages/contracts/`; `rust/`; `apps/api/src/http/`; `.github/`; os próprios checks (`scripts/check-*.mjs`, `scripts/pr-context.mjs`, `scripts/verify*.mjs`, `scripts/ci-*`, `scripts/publish-pr.mjs`); `biome.json`; `knip.json`; compose | Todos os itens abaixo, com atenção especial a regras, mutações, checks e banco (2, 3, 6 e 14). |
| BAIXO | Só documentos, testes (`*.test.ts`, `*.test.tsx`, `*.test.mjs`, `*.spec.ts`), suporte de e2e, experimentos e design | Itens 1, 4, 8 e 12; item 3 quando há regra nova em teste ou helper. Bloqueia critério não reproduzível, teste que deixou de proteger uma regra ou escopo fora da issue. |
| NORMAL | O restante | Todos os itens aplicáveis abaixo. |

Rode só os comandos que provam o diff, em primeiro plano e até o fim. Use os testes dos arquivos e pacotes afetados, typecheck dos pacotes, Biome nos arquivos alterados e `bun run check:pr <arquivo>`. Mudança em Rust, imagem ou e2e pede o passo afetado. O CI local (`bun run ci:local`) roda uma vez no commit final, como descrito em [DEVELOPMENT.md](DEVELOPMENT.md#antes-do-merge), e publica o status `local-ci`.

## Revisão obrigatória

Diff que toca permissão, dados, credenciais ou migration não entra sem revisão independente: o `check:pr` confere pelos caminhos (`scripts/check-pr-gates.mjs`, módulos `policy` e `identity`, login, `*.repo.ts`, `schema.ts`, migrations, cofre, a guarda de `scripts/agent-hooks/`). O parecer vai na seção "Revisão independente" e termina em `VERDICT: APPROVE`; diga nela o harness do revisor, que deve ser outro que não o do autor quando houver. O check lê o texto e não prova quem revisou. O autor roda `bun run check:pr <arquivo> --before-review` antes da revisão; o CI local roda sem o flag.

## Três passadas

Faça uma passada por vez: quem procura tudo junto acha o mais fácil. Os números são os itens da lista abaixo.

| Passada | A pergunta | Itens |
| --- | --- | --- |
| **Bugs** | O código faz o que diz, também no caso ruim? | 1, 3, 4, 5, 14 |
| **Segurança** | Dá para ler, escrever ou agir fora do permitido, ou para desligar um portão? | 2, 6, 7, 8 |
| **Conformidade** | É o que a issue, o plano e os ADRs pedem, nada a mais e nada a menos? | 1, 2, 12, 13, 15; em issue M ou G, confira o diff contra o plano comentado nela |

**Importante** é o que bloqueia, como definido em "Como escrever o achado". **Detalhe** é o resto, inclusive os itens 9, 10 e 11 quando não escondem um defeito: escreva no máximo cinco, os mais úteis, e deixe os demais de fora. Um parecer longo esconde o que importa.

## O que conferir, nesta ordem

1. **Reproduza os critérios de aceite.** Leia a issue antes do diff. Para cada linha da tabela "Critérios de aceite", rode o comando ou siga o passo e compare com a prova escrita. Prova que você não conseguiu reproduzir é achado, mesmo que o código pareça certo.
2. **Tente violar as regras.** As de `AGENTS.md` ("Regras que valem sempre") e as dos ADRs que o pull request toca: peça um recurso de outro workspace e espere 404; procure consulta sem filtro de workspace, permissão decidida fora do módulo `policy`, texto de mensagem de Room em log.
3. **Leia o relatório de mutação do diff, quando houver.** Desde o [ADR-0114](adr/0114-mutacao-so-na-noturna.md), o CI local não roda `bun run test:mutation:changed`; a noturna muta o que entrou na `development` e lista os sobreviventes, com o PR de origem, na issue `Mutantes sobreviventes na development`. Se o autor anexou o relatório, confira o escopo declarado de fontes e testes e os resultados com arquivo e linha. `Survived`, `NoCoverage`, erro, prazo excedido, exceção recusada ou dry run vazio impedem a prova: são achados bloqueantes. Reproduza o comando se a prova não corresponder ao diff; não repita as mutações à mão. Os limites e a seleção de testes estão no [ADR-0075](adr/0075-diff-mutation-testing.md). Comportamentos fora do alcance da ferramenta continuam sendo conferidos pelos itens 1 e 2.
4. **Testes alterados, dependências novas e PR grande.** Se a descrição traz `Testes alterados:`, `Dependência nova:` ou `PR grande:`, confira se o motivo é verdadeiro e suficiente: o check só confere que a linha está visível e tem um motivo de três palavras. Para `PR grande:`, confira por que não cabe dividir o PR em partes verificáveis de até 400 linhas não geradas. Olhe o diff dos testes mesmo sem a linha, porque o check conta casos e asserções e não vê: asserção trocada por outra mais fraca (`toThrow` por `toBeDefined`), `return` antes do `expect`, linha tirada de uma tabela de `it.each`, teste pulado em tempo de execução (`ctx.skip()`). Em dependências, procure `npx -y` em script: é a troca de pacote que o check não vê (`npm:` no catálogo e entrada nova em `overrides` ou `resolutions` ele barra, ADR-0039).
5. **O que o lint não enxerga.** Promise de biblioteca sem `await` (a consulta Drizzle sem `await` não roda e ninguém avisa; também `readFile()`, `app.request()`, `setTimeout(fnAssíncrona)`); erro engolido por `catch { void 0 }` ou `.catch(() => undefined)`; `any` que entra sem a palavra (`JSON.parse` atribuído a um tipo, genérico `parse<T>()`, type guard que mente); `process.env` lido por apelido (`const p = process`, `process[chave]`, `import.meta.env`).
6. **Mudança nos próprios checks.** Se o diff toca `scripts/check-*.mjs`, `scripts/pr-context.mjs`, `scripts/ci-plan.mjs`, `e2e/quarantine.txt`, `biome.json`, `knip.json`, `.github/workflows/` ou uma lista de exceção, confira se o pull request não afrouxou uma regra para ele mesmo passar. Regra de pular nova em `scripts/ci-plan.mjs` precisa de um caso no teste ao lado. Toda regra afrouxada precisa estar dita na descrição.
7. **Skill nova ou alterada.** A execução automática de comandos por skills está ligada (decisão do fundador). Num pull request que adiciona ou altera uma skill em `.agents/skills/`, confira: se ela executa comandos ao ser carregada, e quais; se baixa versão móvel (`@latest`, `npx` sem versão, `curl` de uma branch); e se a origem e a versão do que ela traz de fora estão registradas na própria skill.
8. **Escapes.** Procure no diff `biome-ignore`, `glossary-ignore`, `Stryker disable`, `@ts-expect-error`, `void` diante de uma promise, `.catch(() => undefined)`, `#[allow(clippy::…)]` e entrada nova em lista de exceção (`knip.json`, `overrides` do `biome.json`, `GLOBAL_TABLES`). Cada um precisa de um motivo escrito que se sustente; sem motivo, é achado. Leia cada linha `mutation: exception` do relatório, de marca nova ou antiga: uma marca que já existia, sem mudança no diff, passa a cobrir a linha abaixo dela quando essa linha é reescrita, com o motivo antigo. Para cada uma, pergunte: o motivo ainda vale para este código, ou é regra real sem teste? Regra real sem teste não é exceção, e sim achado bloqueante; o mutante precisa ser equivalente ou inalcançável, em todas as substituições listadas para aquela linha (ADR-0075). Em Rust, `#[allow(clippy::unwrap_used)]` (ou `expect_used`) e um crate sem `[lints] workspace = true` no `Cargo.toml` desligam a regra que nega `unwrap` e `expect`, e o CI passa: um pânico volta a ser possível em produção.
9. **Comentários.** Comentário que narra o que o código já diz, conta a história da mudança ("agora usa X", "antes era Y") ou guarda código desativado é achado. Falta de comentário onde o código parece errado mas é de propósito também é: peça a referência à decisão (`// ADR-0010: ...`).
10. **Idioma.** Código, comentários, mensagens de erro, nomes de teste, mensagens de commit, título do pull request e arquivos da verificação automática (workflows, `.env.example`, `compose.yaml`, `docker/`) em inglês; descrição do pull request e documentos em português. A máquina não detecta idioma, nem assunto de commit sem sentido (`chore: x`).
11. **Tamanho e forma dos arquivos.** Não há limite numérico. Aponte o arquivo que faz mais de uma coisa (mais de um caso de uso, regra de negócio dentro de rota), o que passou de umas 300 linhas e a função que não cabe numa tela, e diga onde dividir.
12. **Escopo.** Tudo o que o diff muda e a issue não pede é achado: refatoração de passagem, abstração para um uso só, código defensivo para caso que não acontece, teste de caso impossível, configuração nova. O que a issue pede e o diff não faz precisa estar em "O que não foi feito".
13. **Documentação que deveria ter mudado.** Decisão de arquitetura nova sem ADR, peça nova sem mudança em `architecture/`, termo novo fora do glossário, comando novo fora de `docs/DEVELOPMENT.md`.
14. **Banco, quando o diff toca o schema.** O teste de convenções confere a chave em `id`, `created_at` como `timestamptz NOT NULL` e `workspace_id NOT NULL`, no Drizzle e no banco das migrations (ADR-0039); confira o que ele não vê: o tipo de `id` e de `workspace_id` e a chave estrangeira composta com o workspace. Arquivo de migration já aplicado não muda (ADR-0003).
15. **Destino do merge.** O pull request vai para `development`; para a `main`, só a promoção e `hotfix/*` (ADR-0016). Nada trava o merge com check vermelho: se você viu um, diga.

## Como escrever o achado

Uma linha por achado: arquivo e linha, o defeito, como você o reproduziu e a gravidade (bloqueia ou não bloqueia). Sem achados, diga o que você rodou; "revisado, tudo certo" não serve.

Bloqueia defeito concreto, critério de aceite não cumprido, violação de regra do `AGENTS.md` ou ADR e mutação de regra nova que sobrevive. O resto não bloqueia e não pede outra rodada: vai para "O que não foi feito". A segunda rodada confere só os achados bloqueantes e as correções deles.

A última linha do parecer é exatamente uma destas, sozinha: `VERDICT: APPROVE` (nenhum achado bloqueia) ou `VERDICT: BLOCK` (há achado bloqueante).

## Formato do pull request

A validação da descrição usa `scripts/check-pr-body.mjs`, pelo `bun run check:pr` e pelo CI local. Os workflows do Actions têm apenas disparo manual; os gates e a operação vigente estão em [DEVELOPMENT](DEVELOPMENT.md). O check falha se:

- faltar alguma seção do modelo, se elas estiverem fora de ordem, ou se uma delas aparecer duas vezes;
- alguma seção estiver vazia, isto é, só com o título ou só com o comentário do modelo. Onde o modelo aceita "Nada" ou "nenhuma", a palavra precisa estar escrita. A exceção é "Revisão independente", que o revisor preenche depois;
- um comentário HTML (`<!--`) ficar aberto sem `-->`: o GitHub esconde tudo o que vem depois dele;
- a tabela de "Critérios de aceite" não tiver ao menos uma linha;
- alguma linha da tabela estiver com o critério vazio;
- alguma linha da tabela estiver com a coluna "Estado" vazia ou com algo diferente de `Verificado`, `Parcial` ou `Não feito` (sem diferenciar maiúsculas);
- alguma linha da tabela estiver com a coluna "Prova" vazia ou só com "N/A", "ok", "-" ou "—";
- faltar a linha `Closes #N`, com N a partir de 1. Valem também `Closes: #12`, `Closes try-agora-ai/agora#12`, `Fixes` e `Resolves`, e a pontuação no fim, como em `Closes #12.`.

O check lê a descrição com um parser conforme o GFM (`micromark`, pelo `mdast-util-from-markdown`), como o GitHub a mostra. Título e tabela dentro de bloco de código ou de `<details>` não contam como seção nem como a tabela de critérios; como texto, contam para a seção não ficar vazia. Como no GitHub, um `<details>` fecha junto com o elemento em que foi aberto (`<pre>`, `<div>`, item de lista, citação, célula de tabela); aberto num parágrafo ou numa ênfase, dobra o resto da descrição. Uma imagem na coluna "Prova", como uma captura de tela, vale como prova. Só contam título e tabela soltos na descrição: dentro de lista ou de citação (`>`), não. A tabela de critérios é a primeira tabela da seção: outra tabela abaixo dela, como a do CI local, não é lida como critérios.

O check confere a forma, não o conteúdo: não confere se a prova prova o critério, nem se a issue citada existe.

O `bun run check:pr` reúne também os checks abaixo. Eles rodam sobre o commit do próprio pull request e o comparam com o ponto em que ele saiu da branch de destino (`development` ou `main`); assim não acusam o que outro pull request já levou para lá (ADR-0015 e ADR-0016):

- **Origem e destino** (`scripts/check-branch-flow.mjs`): falha se um pull request para a `main` não vier de `development` ou de uma branch `hotfix/*`, se um pull request para `development` vier da `main`, ou se o destino for outra branch.
- **Tamanho** (`scripts/check-pr-size.mjs`): soma adições e remoções por `git diff --numstat` e recusa mais de 400 linhas não geradas, salvo com a linha `PR grande: <motivo>`. Exclui `packages/domain/migrations/meta/`, `bun.lock`, `skills-lock.json`, capturas e imagens (`png`, `jpg`, `jpeg`, `gif`, `webp`, `svg`, `ico`, `avif`), `apps/web/src/components/ui/` e as pastas em `.agents/skills/` das skills instaladas no lock da base ou do head. Binários não têm linhas no numstat. O revisor confere se a exceção se sustenta.
- **Testes protegidos** (`scripts/check-test-protection.mjs`): falha se um arquivo de teste (`*.test.*` ou `*.spec.*`) foi apagado ou se, em algum arquivo de teste, caiu o número de casos (`it`, `test`) ou de asserções (`expect`, `assert`). Caso desligado (`todo`, `skip`, `skipIf`, `runIf`, `fails`) não conta como caso. Passa se a descrição tiver a linha `Testes alterados: <motivo>`.
- **Dependência nova** (`scripts/check-new-deps.mjs`): falha se algum `package.json` ganhou uma dependência que não tem a linha `Dependência nova: <pacote> — <motivo>` na descrição. Mudança de versão e pacote do próprio repositório (`workspace:`) não contam.
- **Commits e título** (`scripts/check-commits.mjs`): falha se o assunto de um commit do pull request, ou o título dele, não for `<tipo>: <assunto>` com um dos dez tipos (`feat`, `fix`, `docs`, `chore`, `test`, `refactor`, `ci`, `perf`, `build`, `revert`), sem ponto final e no imperativo. O `Revert "…"` do `git revert` e do botão do GitHub é aceito. Só commits de merge ficam de fora; não há corte por data. O idioma não é conferido por máquina.
- **Plano e revisão** (`scripts/check-pr-gates.mjs`, só no `check:pr`): falha se a issue fechada é M ou G e não tem comentário com o título "Plano" e os arquivos, a ordem, os riscos e a prova; e se o diff toca permissão, dados, credenciais ou migration e a seção "Revisão independente" não termina em `VERDICT: APPROVE`. O autor, antes da revisão, usa `--before-review`, que dispensa só a segunda parte. `gh` sem resposta recusa, porque o plano não foi confirmado.

As linhas `Testes alterados:`, `Dependência nova:` e `PR grande:` só contam se estiverem visíveis na página: fora de comentário HTML, no começo da linha (pode ser item de lista: `- Testes alterados: …`) e com um motivo de pelo menos três palavras que não sejam enchimento. O check informa como corrigir uma declaração ausente ou insuficiente.

Exceções, para o check não travar o próprio repositório:

- **Sem issue associada.** No lugar de `Closes #N`, escreva `Sem issue associada: <motivo>`, com o motivo em palavras. Os critérios de aceite passam a ser os do pedido que originou o trabalho. É o caso da promoção de `development` para a `main`.
- **Promoção.** No pull request de `development` para a `main`, os checks de testes protegidos e de dependência nova não rodam: cada mudança já passou por eles ao entrar em `development`.
- **Automação.** Pull request aberto por `dependabot[bot]` ou `renovate[bot]` é dispensado dos checks de descrição, de tamanho, de testes, de dependências e de commits. A lista é fechada: outra conta, mesmo do tipo Bot (um agente de código que abre pull request por um GitHub App, por exemplo), segue o modelo. O de origem e destino vale para todos.

Para conferir antes de abrir: salve a descrição num arquivo e rode `bun run check:pr <arquivo>`, que roda os checks contra a `origin/development` (`--base origin/main` para uma promoção ou um hotfix).

`Closes #N` só fecha a issue quando o merge entra na branch padrão, que é `development`. É o que se quer: a issue fecha quando o trabalho entra, não quando é promovido.

O GitHub não bloqueia o merge quando um check falha (o plano atual não permite proteger branch). Vale a regra do `AGENTS.md`: só se faz merge com a verificação verde.
