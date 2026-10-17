# pen.dev como lugar de design dos agentes

Consulta e experimentos: **2026-10-15**. Origem: [issue #130](https://github.com/try-agora-ai/agora/issues/130), spike do épico #83. Ferramentas: `@pen.dev/cli` 0.3.12 (comando `pen`), MCP `pencil` do app desktop, plano Free da conta pessoal do fundador. As provas estão em [`design/spike-pen/`](../../design/spike-pen/); as saídas completas dos comandos ficam em `design/spike-pen/logs/`. A decisão é do fundador; nada aqui muda o fluxo de `docs/DESIGN.md` nem os ADR-0022 e ADR-0023.

## Resposta curta

Dá para levar o design inteiro só com agentes, sem abrir o app e sem gastar a cota do MCP da Figma: o CLI tem um editor **headless** que cria, abre, edita, exporta PNG e HTML e salva `.pen` em qualquer caminho; o `.pen` é JSON puro que se gera por código e se versiona no git; uma biblioteca do Agora com variáveis e componentes nasceu de um script, uma tela da Room foi desenhada sobre ela, e um check no estilo da Zoppy confere token e variante. O que não dá: revisão com comentário dentro do pen.dev pelo agente (não há API nem comando), variantes nativas e saída para o Figma. O limite que pesa é o plano: no Free, cada dia em que um agente desenha gasta um dos 5 dias do mês.

**Recomendação:** adotar o pen.dev como lugar de desenho **e** de revisão das telas novas, com a revisão do fundador no pull request do GitHub (PNG exportado pelo CLI e o `.pen` no diff), num piloto com a próxima tela (#127). O Figma fica como referência do que já existe e sai do caminho das telas novas. Isso pede um ADR que substitua o ADR-0022 no ponto "o Figma é a fonte do design", e depende de o fundador aceitar o limite do Free no piloto ou assinar o Pro depois dele.

## O que foi feito

| # | Experimento | Resultado | Prova |
| --- | --- | --- | --- |
| 1 | `pen --help`, `pen interactive --help`, `pen status`, `--list-models`, `--tasks` | CLI com dois modos: agente (`--prompt`) e shell de ferramentas MCP (`interactive`), com app ou headless | `logs/pen-help.txt`, `logs/pen-interactive-help.txt`, `logs/tasks-probe.txt` |
| 2 | Biblioteca gerada por script, sem o app | `agora.lib.pen` com 48 variáveis e 10 componentes; o editor abre, renderiza e regrava sem perda | `build-lib.mjs`, `agora.lib.pen`, `png/lib/`, `logs/lib-open.txt`, `logs/lib-resave-diff.txt` |
| 3 | Tela da Room desenhada por agente (eu, pelo shell headless) | `room.pen` só com instâncias da biblioteca e variáveis `$agora:`; PNG exportado | `room.pen`, `png/room.png`, `logs/screen-*.txt` |
| 3b | Mesma biblioteca, agente do próprio CLI (`--prompt`, Haiku) | Fez uma variação da tela (2 execuções: 53,6 s e 39,3 s, US$ 0,019 e US$ 0,011); a da 2ª está versionada e passa no check | `agent-refused.pen`, `png/agent-refused.png`, `logs/agent-run.txt`, `logs/agent-run-2.txt`, `logs/check-agent-refused.txt` |
| 4 | Exportar HTML + Tailwind | Valores iguais aos do `RoomMessage`, mas tudo literal: perde tokens e componentes | Trecho na seção 4; o arquivo não foi versionado (seção 4) |
| 5 | Figma | Não há exportação; estimativa de custo abaixo; nenhuma chamada ao MCP da Figma | — |
| 6 | Revisão do fundador | PNG e `.pen` no pull request funcionam; comentários do pen.dev não são alcançáveis por agente | — |
| 7 | Check de `.pen` | `check-pen.mjs` passa na tela e acusa as 4 violações plantadas e a cor literal dentro de um replacement | `check-pen.mjs`, `fixtures/`, `logs/check-*.txt`, `scripts/check-pen.test.mjs` |

Todos os caminhos da tabela são relativos a `design/spike-pen/`.

## 1. O CLI

`pen` tem dois modos ([pen.dev CLI](https://docs.pen.dev/for-developers/pen-cli)):

- **Agente:** `pen --in a.pen --out b.pen --prompt "…"` roda um agente (Claude, Codex ou um provedor Pi, como Google) com as ferramentas MCP do pen.dev. Aceita `--library <arquivo.lib.pen>`, `--prompt-file` (imagens de referência), `--usage <json>` (tokens e custo), `--max-failed-calls`, `--export`.
- **Shell de ferramentas:** `pen interactive -o saida.pen [-i entrada.pen]` sobe um editor **headless**, sem janela, e aceita as mesmas ferramentas do MCP (`execute`, `get_app_state`, `read_skill`, `get_style`) mais `save()`, `import_library`, `list_libraries`, `remove_library`. Com `-a desktop`, age no app aberto.

O shell lê comandos da entrada padrão, então roda sem terminal interativo:

```console
$ printf 'save()\nexit()\n' | pen interactive -o /tmp/pen130/empty.pen
pen > Saved /tmp/pen130/empty.pen
$ file /tmp/pen130/empty.pen
/tmp/pen130/empty.pen: JSON text data
$ cat /tmp/pen130/empty.pen
{ "version": "2.21", "children": [], "fileToken": "8ff0598f-…" }
```

Respostas aos pontos da issue:

- **Cria, abre e salva num caminho dado:** sim, nos dois modos. É isso que resolve o bloqueio da #123: o MCP do app age no documento em foco, o shell headless age no arquivo que se passa.
- **Exportação:** `pen --in room.pen --export png/room.png --export-scale 2` exporta sem rodar agente (2 s). Dentro do `execute`, `Export(ids, "png"|"jpeg"|"webp"|"pdf"|"html-tailwind"|"html-css", caminho)`. A documentação avisa que "An export failure can print an error without a nonzero exit status": confira se o arquivo existe.
- **`--tasks`:** o formato não está documentado. Pelas mensagens de erro, é `{"tasks":[{"out":…,"prompt":…}]}` (`Missing required "out" field`, `Missing required "prompt" field`), e a documentação diz que "The CLI currently exits after the first successful task". Na prática, um `pen` por tarefa.
- **Agentes:** `pen --list-models --agent claude` lista de `claude-haiku-4-5` a `claude-fable-5-1`. Sem `ANTHROPIC_API_KEY`, o modo `claude` usou o login local do Claude (o CLI embute o `@anthropic-ai/claude-agent-sdk`); o custo saiu em `--usage`: `"totalCostUsd": 0.0192`, 6 turnos, 53,6 s. O agente do CLI aprova sozinho todas as ferramentas, inclusive `WebSearch` e `WebFetch` (aviso `CLAUDE_SDK_CAN_USE_TOOL_SHADOWED` no log).
- **Limites do plano:** o CLI não mostra saldo. A [página de preços](https://pen.dev/pricing) diz, no Free: "1 agent at a time", "5 days / month designing with an agent for free", "CLI and headless editor", e no FAQ "Any day you design with an agent in pen.dev counts as one day", "whether the agent is inside pen.dev or connected through MCP, like Claude Code", "MCP tool calls are unlimited on those days, and days you don't use an agent don't count". O Pro (US$ 16 por usuário por mês) dá "Design with agents every day" e até 3 agentes em paralelo.

## 2. Biblioteca do Agora gerada por código

[`build-lib.mjs`](../../design/spike-pen/build-lib.mjs) escreve `agora.lib.pen` direto em JSON. Na época da pesquisa, ele lia os valores do bloco `:root` de `apps/web/src/index.css`; desde a #87, os valores são escritos no próprio script, e o `bun run check:tokens` confere que o CSS os copia (ADR-0028):

```console
$ node design/spike-pen/build-lib.mjs
agora.lib.pen: 48 variables, 10 components
```

- **Variáveis** com os nomes do `docs/DESIGN.md`: `color/<token>` (os do shadcn e os do Agora: `color/message-own`, `color/agent-tint`, `color/action-hover`), `radius/sm…2xl`, `radius/full`, `radius/composer`, `spacing/<passo>` na escala do Tailwind e `font/sans`. O `.pen` aceita `/` no nome da variável e uma variável pode apontar para outra (`ColorOrVariable`), então as collections de variáveis `Primitives` e `Tokens` do Figma cabem; o CSS de hoje não tem primitivos, e por isso o spike só gerou tokens.
- **Componentes:** `Controls / Button` (Variant=Default|Outline|Ghost, Size=Default|Icon), `Conversation / Message bubble` (Side=Start|End, State=Default|Sending|Not sent) e `Room / Composer` (State=Empty|Refused, com o botão de envio como instância aninhada). Como na Zoppy, cada variante é um componente (`reusable: true`) com `metadata: { type: "agora", component, variant }`, e o nome segue o do Figma: `Controls / Button / Variant=Outline, Size=Default`.

**O app aceita o JSON escrito à mão?** Sim. O editor headless abriu o arquivo, listou os 10 componentes e as 48 variáveis, não acusou problema de layout e exportou os PNGs (`logs/lib-open.txt`). Ao regravar, a única diferença foi tirar valores padrão (`fontWeight: "400"`, `alignItems: "start"`), reordenar chaves e acrescentar `fileToken` (`logs/lib-resave-diff.txt`). O documento salvo pelo app desktop também é JSON (`file …/untitled.pen: JSON text data`). As instruções do MCP dizem que ".pen files are encrypted", o que não vale para esta versão.

**É seguro?** Com cuidado. A [documentação do formato](https://docs.pen.dev/for-developers/the-pen-format) diz "Use pen.dev, its MCP tools, or the CLI to make changes instead of editing serialized IDs and references by hand" e "we reserve the right to introduce breaking changes in the .pen format"; o `version` foi de `2.19` (fixtures da Zoppy) a `2.21` (hoje). Gerar a biblioteca por script e abrir uma vez no editor headless para conferir é seguro; editar telas à mão não é o caminho: a tela vai pelo `execute`.

**Uma mudança na biblioteca chega às telas?** Sim: depois de mudar o alinhamento de `Side=End` no script, a tela já existente mostrou as mensagens próprias à direita ao reabrir, sem editar `room.pen`.

## 3. Tela desenhada por agente

A tela `Room / Conversation / With messages` (`room.pen`) foi desenhada em quatro chamadas `execute` pelo shell headless: barra lateral, cabeçalho com `Add people`, quatro mensagens (`Side=Start` de Ana e do agent Atlas, `Side=End` e `State=Sending`) e o compositor. Só instâncias da biblioteca e variáveis `$agora:`.

![Room desenhada pelo agente](../../design/spike-pen/png/room.png)

Dois tropeços que entram na skill, se o fluxo for adotado:

- `import_library` dá um apelido aleatório à biblioteca (`"imports": { "Q": "agora.lib.pen" }`). Troquei para `agora` no JSON antes de desenhar; o check depende desse nome.
- O id de um filho dentro de uma instância de biblioteca leva o apelido: `gGD2k/agora:button-outline-label`, não `gGD2k/button-outline-label`. Com o id sem apelido, `Insert(..., { descendants })` **descarta o override sem aviso** (os textos ficaram "Message text"); `Update(inst + "/agora:" + id, …)` funciona.

O agente do próprio CLI também funcionou: com `--model claude-haiku-5-5`, copiou a tela e trocou o compositor por `State=Refused`. A primeira execução (`logs/agent-run.txt`) não deixou o `.pen` no repositório; refiz com o mesmo prompt, gravando em `agent-refused.pen` (`logs/agent-run-2.txt`). O resultado é uma instância `agora:composer-refused`, sem variável própria e sem valor literal, o check passa (`logs/check-agent-refused.txt`) e o PNG exportado saiu idêntico byte a byte ao da primeira execução. O resumo do agente diz que mudou `room.pen`; não mudou (o `git status` só mostrou o arquivo novo).

## 4. Saída para o código

`Export([tela], "html-tailwind", …)` gera um HTML com Tailwind por CDN e valores fixos. O balão de mensagem sai assim:

```html
<div data-pencil-name="Bubble"
  class="box-border w-[540px] h-fit shrink-0 flex flex-col gap-[8px] p-[12px_18px] justify-start items-start bg-[#f7f7f4] rounded-[21.6px]">
```

O `RoomMessage` faz `w-[540px] flex-col gap-2 rounded-2xl px-[18px] py-3 bg-muted`. Os valores conferem, mas o HTML perde o que o agente de código precisa: os tokens viram cor fixa (`bg-[#f7f7f4]`, nenhum `var(--…)` no arquivo), as instâncias viram `div` soltas (só sobra `data-pencil-name`) e as variantes somem. Serve como referência visual, não como código. O arquivo (23 KB) não foi versionado: o `bun run lint` barra o SVG dos ícones sem `title` (`lint/a11y/noSvgWithoutTitle`), e arquivo gerado não se corrige à mão; para refazer, rode `Export(["THT71"], "html-tailwind", "<pasta>/room.html")` (o destino é um arquivo; uma pasta dá `EISDIR`) com `pen interactive -i design/spike-pen/room.pen -o <cópia>.pen`; o modo headless exige o `-o` ([pen.dev CLI](https://docs.pen.dev/for-developers/pen-cli)), e sem ele o comando sai com código 1 (`--out (-o) is required in headless mode`).

**O `.pen` ajuda o agente de código?** Sim, mais que o HTML e sem a cota da Figma: é um arquivo no repositório que o agente lê sem ferramenta especial, com o nome do componente e da variante (`agora:message-end-sending` → `Conversation / Message bubble`, `Side=End, State=Sending`), o token de cada valor (`$agora:color/muted`) e o texto. É a mesma ligação por nome do ADR-0023, sem chamada externa. Achado de passagem: o `docs/DESIGN.md` diz que `Conversation / Message bubble` é `MessageBubble` em `message-bubble.tsx`, mas o código tem `RoomMessage` em `room-message.tsx`.

## 5. Saída para o Figma

Não há exportação do pen.dev para o Figma ([Import and export](https://docs.pen.dev/core-concepts/import-and-export) só documenta o sentido Figma → pen.dev). Subir uma tela aprovada com instâncias de `30 / Components` seria um script do agente pelo MCP da Figma: ler os componentes e as chaves (`search_design_system` ou `get_metadata`, 1 chamada, guardada para as próximas telas), um `use_figma` que monta o frame com as instâncias e os textos (1 chamada) e um `get_screenshot` para conferir (1). São **3 a 6 chamadas por tela**, contando uma correção, das 200 por dia do plano Pro da Figma; o mapeamento é direto porque os nomes são os mesmos. O custo real é escrever e manter esse tradutor de layout `.pen` → auto layout. `generate_figma_design` é isento da cota, mas captura uma página como camadas soltas, sem instâncias. Nenhuma chamada ao MCP da Figma foi feita neste spike.

A alternativa é o Figma deixar de ser o lugar de revisão das telas novas (seção "Proposta").

## 6. Revisão do fundador

- **Por PNG e pull request: dá.** O CLI exporta o PNG da tela sem agente e sem o app (`pen --in room.pen --export room.png --export-scale 2`), o `.pen` vai no diff, e os comentários ficam no GitHub, que todo agente lê e responde com `gh`, sem token pessoal, sem script de comentários e sem cota. O que se perde em relação ao Figma: comentar ancorado num ponto da tela e abrir a tela navegável.
- **Comentários no pen.dev:** a página de preços lista "Sharing, snapshots, versions, comments, download" no Free, mas nenhuma página da documentação descreve comentários ([Sharing](https://docs.pen.dev/core-concepts/sharing) e [Interface](https://docs.pen.dev/core-concepts/pencil-interface) não falam deles), e nem o CLI nem o MCP têm ferramenta para lê-los. Não testei, porque compartilhar exige o diálogo do app desktop e sobe o documento para um link aberto ("Anyone with the link can view and download the shared files").

## 7. Check de `.pen`

[`check-pen.mjs`](../../design/spike-pen/check-pen.mjs) segue as regras da Zoppy (`scripts/check/rules/no-literal.ts` e `variant-listed.ts` em `~/work/zoppy/design-system`) lendo o JSON direto:

- `token/no-literal`: `fill`, `stroke`, `gap`, `padding` e `cornerRadius` vêm de `$agora:` na tela (e de `$` na biblioteca), também nos overrides de instância e dentro dos nós que substituem um filho da instância (replacement: entrada de `descendants` com `type`, que passa por todas as regras como um filho comum); zero vale como ausência.
- `component/variant-listed`: a variante declarada numa instância existe na biblioteca; na biblioteca, todas as variantes de um componente têm os mesmos eixos.
- `component/from-library`: a tela não define componente próprio e só referencia componentes `agora`.
- `component/name` e `component/area`: o nome é `Área / Componente / Eixo=Valor` e a área é uma das de `docs/DESIGN.md`.

```console
$ node design/spike-pen/check-pen.mjs design/spike-pen/room.pen
room.pen: ok
$ node design/spike-pen/check-pen.mjs design/spike-pen/fixtures/violations.pen
fixtures/violations.pen: 5 finding(s)
  token/no-literal  /Room / Conversation / With messages/Sidebar  fill=#202522
  component/variant-listed  /Room / Conversation / With messages/Main/Conversation/Message / Ana  Side=Middle, expected Start | End
  token/no-literal  /Room / Conversation / With messages/Main/Conversation/Message / Atlas  agora:message-start-default-bubble.fill=#edf2ff
  token/no-literal  /Room / Conversation / With messages/Main/My button  padding=10
  component/from-library  /Room / Conversation / With messages/Main/My button  component defined in the screen
$ node design/spike-pen/check-pen.mjs design/spike-pen/fixtures/replacement.pen
fixtures/replacement.pen: 1 finding(s)
  token/no-literal  /Room / Conversation / With messages/Main/Composer/agora:composer-empty-actions/Red  fill=#ff0000
```

`fixtures/replacement.pen` foi feita pelo shell headless (`Replace("T4VUHM/agora:composer-empty-actions", { type: "frame", … fill: "#ff0000" })`, `logs/fixture-replacement.txt`): o editor aceita e renderiza a cor literal. A primeira versão do check só olhava as propriedades das entradas de `descendants` e deixava passar esse caso (achado da revisão do pull request). `scripts/check-pen.test.mjs`, no `bun run verify`, cobre a tela limpa, essa fixture e um replacement com `ref` de fora da biblioteca e componente próprio.

Fica de fora, como na Zoppy: tipografia (o `.pen` não tem estilo de texto; tamanho e peso são literais) e medidas que não são espaçamento nem raio (largura, altura, opacidade).

## Custos e uso do plano

| Recurso | Uso neste spike |
| --- | --- |
| Dias de design com agente do pen.dev (Free: 5 por mês) | Tudo foi feito em 2026-10-15, então no máximo **1 dia**. O CLI não mostra o saldo; pela regra de preços, o shell headless guiado por mim e o `--prompt` contam como agente. |
| Agente do CLI | 2 execuções, com Haiku pelo login do Claude: US$ 0,0192, 6 turnos, 53,6 s (`logs/agent-run.txt`); US$ 0,0109, 8 turnos, 39,3 s (`logs/agent-run-2.txt`), ainda em 2026-10-15 |
| Gerações de imagem do pen.dev (Free: 25 por mês) | 0 |
| MCP `pencil` do app | 4 chamadas: 2 `get_app_state`, 1 `read_skill` (recusada: "A file needs to be open in the editor"), 1 `execute` só de leitura |
| MCP da Figma | 0 |

## Riscos

- **O MCP do app ignora o caminho do arquivo.** O `execute` do MCP tem o parâmetro `filePath`; chamei com o caminho de uma cópia minha e a leitura rodou no documento em foco do usuário (`bi8Au Frame`, de `untitled.pen`). Foi só leitura e nada mudou, mas um agente que escreva pelo MCP do app pode alterar o documento de outra pessoa. Regra: agente usa só `pen interactive -o` (headless), nunca o MCP do app.
- **Plano Free:** 5 dias por mês e um agente por vez. Um dia de trabalho de design por semana já esgota o mês; dois agentes no mesmo dia não podem desenhar juntos.
- **Formato que muda:** `version` 2.19 → 2.21 em semanas, e mudança incompatível é permitida pela documentação. O script da biblioteca e o check leem o JSON e podem quebrar; o editor converte formatos antigos ao abrir.
- **`fileToken`:** o editor acrescenta um UUID a cada arquivo salvo, sem documentação. Os arquivos versionados aqui foram salvos sem ele e reabriram normalmente.
- **Sem variantes nativas:** o conjunto de variantes é convenção nossa (`metadata` e nome); só o check a protege.
- **Overrides descartados sem aviso** quando o id não leva o apelido da biblioteca (seção 3).
- **Agente do CLI sem freio de ferramenta:** aprova `WebFetch` e `WebSearch` sozinho.
- **Fornecedor pequeno e CLI 0.x:** a documentação tem lacunas (`--tasks`, comentários, limites) e muda.

## Proposta de fluxo

Para telas e componentes novos, a partir da decisão do fundador:

1. **Biblioteca:** `design/agora.lib.pen`, gerada por script a partir de `apps/web/src/index.css` e da lista de componentes (o `build-lib.mjs` vira `scripts/`), com o check no `bun run verify`. Componente novo entra no script, no mesmo pull request que o cria.
2. **Design:** a issue de design (`mode: hitl`, `needs: design`) produz `design/screens/<issue>-<assunto>.pen`, desenhado pelo agente com `pen interactive` headless, só com instâncias de `agora` e variáveis `$agora:`; o check passa; os PNGs de cada estado vão no pull request, gerados por `pen --export`.
3. **Revisão:** o fundador comenta no pull request (na linha do PNG ou do `.pen`, ou na conversa); o agente responde com o PNG novo. O ok é a aprovação do pull request, que entra em `development`.
4. **Código:** a issue de código lê o `.pen` aprovado do repositório (nome do componente, variante e token) e mostra o PNG do design ao lado da captura do app.

**O que muda no `docs/DESIGN.md`:** "Sentido" e "Acesso de agentes" passam a apontar para o `.pen` no repositório e para o CLI; a seção "Feature com tela" troca o Figma e os comentários pela revisão no pull request; "Ler e responder comentários" e "Cota do MCP" ficam só para consultas ao Figma legado; as páginas `30 / Components`, `40 / Screens` e `50 / Explorations` viram pastas (`design/agora.lib.pen`, `design/screens/`, branch do pull request); "Nomes" e "Variáveis" continuam valendo, com a regra de `metadata` para variantes. O glossário ganha "biblioteca" se o termo entrar no código.

**Pede ADR novo?** Sim. Ele substitui o ADR-0022 no ponto "o Figma é a fonte do design" (o resto, como o sentido design → código e os nomes, continua) e registra a regra do headless e o limite do plano. O ADR-0023 continua: a ligação pelo nome é a mesma. Fica fora do modelo `architecture/`, como o ADR-0022, porque é esteira de desenvolvimento.

**Alternativas avaliadas:**

- **Só como rascunho, com o Figma ainda como lugar de revisão:** mantém a cota e o script de comentários e soma o tradutor `.pen` → Figma (seção 5). Vale se o fundador quiser continuar revisando no Figma.
- **Não adotar:** volta ao gargalo da cota de 200 chamadas por dia e dos cliques, que motivou a issue.

## Perguntas para o fundador

1. Aceita revisar telas pelo PNG e pelo `.pen` no pull request do GitHub, sem comentário ancorado no desenho? Recomendo sim, num piloto com a #127.
2. O Figma deixa de ser a fonte das telas novas e fica como referência do que já foi feito? Recomendo sim; o ADR substituto vem junto com a decisão.
3. Piloto no Free (5 dias por mês, um agente por vez) e decisão sobre o Pro (US$ 16 por mês) depois do piloto? Recomendo o piloto no Free.
4. A conta do pen.dev fica pessoal ou vira uma organização do Agora? As chaves de CLI para CI (`PEN_CLI_KEY`) são por organização, e o recurso de "Organization developer keys" é do Pro.

## Fontes

- [pen.dev CLI](https://docs.pen.dev/for-developers/pen-cli), [The .pen format](https://docs.pen.dev/for-developers/the-pen-format), [Design libraries](https://docs.pen.dev/core-concepts/design-libraries), [Components](https://docs.pen.dev/core-concepts/components), [Import and export](https://docs.pen.dev/core-concepts/import-and-export), [Sharing](https://docs.pen.dev/core-concepts/sharing), [Interface](https://docs.pen.dev/core-concepts/pencil-interface), [AI agents](https://docs.pen.dev/core-concepts/ai-agents), [Design to code](https://docs.pen.dev/design-and-code/design-to-code), [Code on canvas](https://docs.pen.dev/core-concepts/code-on-canvas), [Troubleshooting](https://docs.pen.dev/troubleshooting) e [preços](https://pen.dev/pricing), consultados em 2026-10-15.
- O guia `pen-dev`, skill servida pelo próprio CLI (`read_skill()`, `pen-schema.md`, `execute.md`), versão de `@pen.dev/cli` 0.3.12, consultada em 2026-10-15; não versionada aqui.
- O design-system da Zoppy em `~/work/zoppy/design-system` (commit `e39b864`), só leitura: `scripts/check/pen-adapter.ts` e `scripts/check/rules/`.
