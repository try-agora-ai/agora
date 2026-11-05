# Mapa da documentação

Cada fato mora num lugar só. Esta página diz onde, para quem, como se mantém em dia e o que uma máquina confere. Ela não repete o conteúdo dos documentos. `bun run check:docs`, no `bun run verify` e no CI, falha se um documento de `docs/` ficar fora desta tabela ou se uma linha apontar para arquivo que não existe.

A regra do mapa: todo `.md` de `docs/` tem um link nesta tabela, ou no `README.md` da própria pasta, quando a tabela tem link para esse `README.md` (é o caso de `docs/adr/`). Citar só o nome da pasta não basta: documento sem link é documento que ninguém acha.

| O quê | Onde mora | Quem lê | Como se mantém vivo | Conferido automaticamente |
| --- | --- | --- | --- | --- |
| Ativar e provar modelos de assinatura no dogfood interno | [Modelos de assinatura](subscription-models.md) | fundador e operação | Ao mudar autenticação, catálogo ou execução | Testes do adaptador do pi e `bun run check:docs` |
| Instruções sempre válidas para agentes, de qualquer ferramenta | [`AGENTS.md`](../AGENTS.md) | agente | Mudança em pull request próprio. Só entra o que vale em toda sessão e para qualquer papel; o que é de um papel vai para `docs/` ou para uma skill | `bun run check:agents`, no `bun run verify` e no CI: até 100 linhas e 1.500 palavras. `bun run check:docs`: os ponteiros (link relativo, `bun run <script>`, skill e ADR citados) de todo `AGENTS.md`, de `docs/` e das skills do Ágora existem |
| Instruções de uma pasta só | `AGENTS.md` da pasta (`apps/web`, `experiments`) | agente | Lido antes de alterar a pasta, por instrução do `AGENTS.md` da raiz; muda no pull request que muda a regra da pasta | Não |
| Padrões de desenvolvimento, sob demanda | [`.agents/skills/`](../.agents/skills/README.md) | agente | As do Ágora: campo `revisada-em`; o retorno de cada issue vira pull request próprio. As instaladas (`skills-lock.json`): só por `npx skills update`, no workflow "Skills update" de disparo manual; operação em [DEVELOPMENT](DEVELOPMENT.md#github-actions). Manutenção dos docs e READMEs: skill `manutencao-docs` no catálogo | `bun run check:skills`, no `bun run verify` e no CI: caracteres invisíveis e byte NUL em todas; nas do Ágora, também o que executam ao carregar. `bun run check:docs`: toda pasta de skill está no catálogo e vice-versa |
| Modelo do pedido de intenção, antes de um épico | [`docs/agents/intent-request.md`](agents/intent-request.md) |
| O que as skills instaladas precisam saber do Ágora: issues, rótulos, glossário e ADRs | [`docs/agents/domain.md`](agents/domain.md), [`issue-tracker.md`](agents/issue-tracker.md) e [`triage-labels.md`](agents/triage-labels.md) | agente | Muda quando o formato da issue, os rótulos ou as regras de glossário e ADR mudam | Não |
| Índice da documentação oficial das bibliotecas | [`docs/LIBRARIES.md`](LIBRARIES.md) | agente | Atualizado no pull request que acrescenta, troca ou sobe de versão maior uma biblioteca | Não |
| Apresentação do projeto e início rápido | [`README.md`](../README.md) e o `README.md` de cada pasta | os dois | Atualizado no pull request que muda o comando ou a pasta | Não |
| Decisões de arquitetura (ADR) | [`docs/adr/`](adr/README.md) | os dois | Decisão nova vira ADR no mesmo pull request; ADR aceita não é editada, é substituída | `bun run check:docs`: todo ADR está no índice e vice-versa. O conteúdo, não; cada ADR diz, em "Como é conferido", o que impõe a decisão |
| Pesquisa de hospedagem que sustenta o ADR-0021 | [`docs/research/railway-hosting.md`](research/railway-hosting.md) | os dois | Fontes oficiais e data de consulta; revalidar ao implantar ou rever a hospedagem | Não; conferência das fontes na revisão |
| Spike do pen.dev como lugar de design dos agentes (#130), com as provas em `design/spike-pen/` | [`docs/research/pen-dev.md`](research/pen-dev.md) | os dois | Histórico: o fluxo foi adotado pelo ADR-0028 e saiu das telas novas pelo ADR-0065; não é mais revalidado | Não; `design/spike-pen/check-pen.mjs` roda à mão |
| Comparação do app com o `agora-prototype`, tela a tela e componente a componente, e a proposta de issues (#171) | [`docs/research/prototype-gap.md`](research/prototype-gap.md) | os dois | Snapshot histórico de #171, com capturas de 2026-10-16 num commit fixo; nova análise e plano vão para comentário na issue do trabalho | Não; conferência das capturas na revisão |
| Padrões de código, o check de cada um e o que os checks não barram | [ADR-0015](adr/0015-padroes-de-codigo-e-verificacoes.md), com o que o [ADR-0039](adr/0039-checks-fecham-troca-de-pacote-desvio-de-fronteira-e-colunas-obrigatorias.md) mudou nessa lista | os dois | Regra nova entra com o check e com a linha na tabela "Como é conferido"; brecha achada entra em "O que os checks não barram" | `bun run verify` e os checks de pull request descritos em [DEVELOPMENT](DEVELOPMENT.md) |
| Branches: de onde o trabalho sai, para onde volta e a limpeza | [ADR-0016](adr/0016-modelo-de-branches-development-e-main.md) | os dois | Muda por ADR novo | `scripts/check-branch-flow.mjs`; operação dos checks e do relatório manual de branches em [DEVELOPMENT](DEVELOPMENT.md) |
| Roteiro do revisor independente | [`docs/REVIEW.md`](REVIEW.md) | agente revisor | Muda quando um defeito escapa da revisão ou quando um item passa a ser conferido por máquina | Não |
| Ambiente de worktrees, como rodar em detalhe, demonstrações, comandos e checks, gates, stack, migrations, configuração, imagens, observabilidade e promoção para a `main` | [`docs/DEVELOPMENT.md`](DEVELOPMENT.md) | pessoas e agentes | Atualizado quando o setup ou os comandos de validação mudam | Checks do projeto |
| Como medir a web com as metas do épico #449 | [`docs/MEASURE-WEB.md`](MEASURE-WEB.md) | fundador e agentes | Método, perfis, métricas e limites do roteiro de produção | Não |
| Termos do produto | [`docs/GLOSSARY.md`](GLOSSARY.md) | os dois | Aprovado pelo fundador; termo novo entra como proposta no pull request que o cria e vale com a aprovação dele | `bun run check:glossary`, no `bun run verify` e no CI: falha se achar sinônimo proibido |
| Como usar o Ágora, para quem usa o produto, em inglês: a fonte da Skill "Agora help" (ADR-0083) | [`apps/run-worker/help/`](../apps/run-worker/help/README.md) | pessoas, e o Metis | Muda no pull request que muda a tela descrita, com os nomes de interface do glossário | `bun run check:glossary`; o conteúdo, só na revisão |
| Design: tela direto no app na v1 interna (ADR-0079), referências visuais, nomes, tokens e escala tipográfica | [`docs/DESIGN.md`](DESIGN.md) | os dois | Muda no pull request que muda o fluxo, um nome, um token ou uma área de componente | `bun run check:tokens`: tokens e escala tipográfica da web; comportamento, acessibilidade e coerência visual são conferidos na revisão |
| Estrutura do sistema (LikeC4) | [`architecture/`](../architecture/README.md) | os dois | Muda no pull request que muda a arquitetura; marca `#entregue` no pull request que entrega a peça | `bun run arch:validate`, no CI (sintaxe e referências) |
| Como o staging no Railway é montado e operado: serviços, variáveis, deploy, logs, migrations, desligar e restaurar | [`docs/staging.md`](staging.md) | os dois | Atualizado no pull request que muda uma variável, um serviço ou um passo de operação do ambiente | Não |
| Prova dos connectors contra o Notion e o Drive de verdade: o que o fundador faz uma vez para obter os tokens, onde eles ficam e como a prova roda (#260) | [`docs/real-sources-proof.md`](real-sources-proof.md) | os dois | Atualizado no pull request que muda o comando, uma variável ou um passo da prova | Não; `bun run proof:sources` roda à mão, fora do `bun run verify` |
| Sessão do Claude Code na nuvem | [`docs/cloud.md`](cloud.md) e `scripts/cloud/` | os dois | Atualizado no pull request que muda os scripts ou o hook da sessão | Não |
| Formatos de requisição, resposta e erro | `packages/contracts` | os dois | É código: o schema é a referência | `bun run typecheck` e os testes |
| Schema do banco | `packages/domain` (`*.schema.ts` e `migrations/`) | agente | É código: o SQL revisado é a referência | Testes de integração criam o banco pelas migrations; `schema.unit.test.ts` confere nomes, colunas obrigatórias (chave, tipo e `NOT NULL`) e `timestamptz` no Drizzle, e `schema.int.test.ts`, as mesmas regras no banco das migrations |
| Trabalho a fazer e feito, com a pesquisa, o plano e o handoff de cada trabalho | Issues, épicos e Milestones do GitHub; pesquisa, plano e handoff em comentário na issue ([`docs/agents/issue-tracker.md`](agents/issue-tracker.md)) | os dois | A issue é a fonte da verdade; fecha quando o pull request entra em `development`, a branch padrão | Não |
| Registro do trabalho de cada entrega | Descrição do pull request, no modelo de [`.github/pull_request_template.md`](../.github/pull_request_template.md) | pessoa (o fundador) | Escrita pelo autor; a seção de revisão, pelo revisor | `bun run check:pr`; operação em [DEVELOPMENT](DEVELOPMENT.md) |
| Decisões de produto e roteiro | Fora deste repositório, no espaço de planejamento | pessoa e agente de planejamento | A issue copia a regra de que precisa | Não |

## Aposentar um documento ou uma skill

A instrução operacional ou skill substituída sai no pull request que a substitui, com a fonte nova e seus ponteiros atualizados juntos; `bun run check:docs` confere referências restantes. Antes de retirar um arquivo, confira consumidores em código, configuração, testes e geradores, além de links. A descrição do pull request registra o destino da informação necessária. Idade e ausência de link isolada não bastam para apagar.

ADRs aceitos seguem a regra de substituição do [índice de decisões](adr/README.md); pesquisa histórica que sustenta decisão, provas, licenças e fontes de geradores preservam sua função. Help lido no runtime exige validação do consumidor. Para inventariar e decidir o menor lote de manutenção, use `manutencao-docs` no [catálogo de skills](../.agents/skills/README.md). O nome antigo de um termo segue a regra de sinônimos de [`docs/GLOSSARY.md`](GLOSSARY.md).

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
