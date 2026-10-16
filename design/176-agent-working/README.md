# #176 · Agent trabalhando e mensagem de agent no pen.dev

Desenho da [issue #176](https://github.com/try-agora-ai/agora/issues/176), proposta A de [`docs/research/prototype-gap.md`](../../docs/research/prototype-gap.md). São duas partes:

- **Migração.** O desenho aprovado no Figma, sem redesenhar: a terceira rodada da [#103](https://github.com/try-agora-ai/agora/issues/103#issuecomment-6200433479) ([promoção](https://github.com/try-agora-ai/agora/issues/103#issuecomment-6201489059)) e o `Actor=Agent` da [#111](https://github.com/try-agora-ai/agora/issues/111#issuecomment-6201331686).
- **Desenho novo, com aceite do fundador pendente.** O que nenhuma das duas desenhou.

Os arquivos `.pen` são feitos pelo editor sem interface (`pen interactive -o`), como os da [#123](../123-members/README.md) e da [#138](../members-panel/README.md). Eles usam só instâncias de `design/spike-pen/agora.lib.pen` e variáveis `$agora:`. O código segue este desenho na #19 e na #20 (ADR-0028).

| Arquivo | O que tem |
| --- | --- |
| `agent-working.pen` | As 10 telas de `Screens / Agent working` (Figma `392:25251`), com os mesmos nomes e textos |
| `sets.pen` | Cada conjunto migrado montado como no Figma, para comparar com a captura |
| `proposals.pen` | O desenho novo, com aceite do fundador pendente (veja "Desenho novo") |
| `figma/` | As capturas dos nodes aprovados, lidas pelo MCP da Figma em 2026-10-16 |

Os PNG das telas ficam em `png/<tela>.png` e os dos conjuntos em `png/sets/`, os dois em escala 1, como as capturas. Os de cada componente novo da biblioteca ficam em `png/components/`, em escala 2.

## Como refazer

```console
$ node design/spike-pen/build-lib.mjs                  # a biblioteca, se mudou
$ node design/176-agent-working/build.mjs              # todos os arquivos, os PNG e os componentes
$ node design/176-agent-working/build.mjs proposals    # um arquivo só
$ node design/spike-pen/check-pen.mjs design/176-agent-working/*.pen
```

`build.mjs` escreve cada `.pen` do zero, só com o import `agora`, e manda os comandos `execute` ao editor sem interface. Cada execução gera ids novos. A saída de cada sessão fica em `logs/<arquivo>.txt`. A do check, rodado em todos os `.pen` do repositório, fica em `logs/check.txt`.

## Migração: Figma ao lado do pen.dev

Cada linha põe a captura do node aprovado ao lado do PNG do pen.dev, no mesmo tamanho.

| Componente | Figma | pen.dev |
| --- | --- | --- |
| `Conversation / Working line` (`380:23138`): State=One, Several, With queue, Stopped, Failed × Placement=Inline, Pinned | ![](figma/conversation-working-line.png) | ![](png/sets/set-conversation-working-line.png) |
| `Work / Activity queue item` (`380:23405`): Working, Working expanded, Queued, Done, Stopped, Failed | ![](figma/work-activity-queue-item.png) | ![](png/sets/set-work-activity-queue-item.png) |
| `Work / Activity queue` (`380:23671`): Epic 1, Epic 4, Stopped, Failed | ![](figma/work-activity-queue.png) | ![](png/sets/set-work-activity-queue.png) |
| `Work / Side panel header`, `Active=Activity` (`364:14991`) | ![](figma/work-side-panel-header-activity.png) | ![](png/sets/set-work-side-panel-header-active-activity.png) |
| `Conversation / Message bubble`, `Actor=Agent, State=Sent` (`380:23269`) | ![](figma/conversation-message-bubble-agent-sent.png) | ![](png/sets/set-conversation-message-bubble-actor-agent.png) |
| `Conversation / Reply quote` (`372:17977`) | ![](figma/conversation-reply-quote.png) | ![](png/sets/set-conversation-reply-quote.png) |
| `Conversation / Run step` (`363:14858`): Done, Current | ![](figma/conversation-run-step.png) | ![](png/sets/set-conversation-run-step.png) |
| `Conversation / Step pulse` (`363:14845`) | ![](figma/conversation-step-pulse.png) | ![](png/components/step-pulse.png) |
| `Conversation / Working dots` (`363:14841`) | ![](figma/conversation-working-dots.png) | ![](png/components/working-dots.png) |
| Ícones `reply` (`372:17972`), `circle-alert` (`355:13099`), `octagon-pause` (`355:13104`) | ![](figma/icon-reply.png) ![](figma/icon-circle-alert.png) ![](figma/icon-octagon-pause.png) | Glifos do Lucide pelo nome, como todo ícone do `.pen`; aparecem na `Reply quote` e nos estados Stopped e Failed |

E as telas:

| Tela | Figma | pen.dev |
| --- | --- | --- |
| Right after the request (`380:23767`) | ![](figma/room-agent-working-right-after-the-request.png) | ![](png/room-agent-working-right-after-the-request.png) |
| Other messages arrived (`380:23934`) | ![](figma/room-agent-working-other-messages-arrived.png) | ![](png/room-agent-working-other-messages-arrived.png) |
| Scrolled up, line pinned (`380:24131`) | ![](figma/room-agent-working-scrolled-up-line-pinned.png) | ![](png/room-agent-working-scrolled-up-line-pinned.png) |
| Two agents working (`380:24364`) | ![](figma/room-agent-working-two-agents-working.png) | ![](png/room-agent-working-two-agents-working.png) |
| Activity, epic 1 (`380:24569`) | ![](figma/room-agent-working-activity-epic-1.png) | ![](png/room-agent-working-activity-epic-1.png) |
| Activity with a queue, epic 4 (`380:24949`) | ![](figma/room-agent-working-activity-with-a-queue-epic-4.png) | ![](png/room-agent-working-activity-with-a-queue-epic-4.png) |
| Answer arrived (`380:25346`) | ![](figma/room-agent-working-answer-arrived.png) | ![](png/room-agent-working-answer-arrived.png) |
| Answer arrived, queue moves on (`380:25548`) | ![](figma/room-agent-working-answer-arrived-queue-moves-on.png) | ![](png/room-agent-working-answer-arrived-queue-moves-on.png) |
| Stopped at the step limit (`380:25769`) | ![](figma/room-agent-working-stopped-at-the-step-limit.png) | ![](png/room-agent-working-stopped-at-the-step-limit.png) |
| Failed (`380:26064`) | ![](figma/room-agent-working-failed.png) | ![](png/room-agent-working-failed.png) |

### Diferenças

Textos, cores, tipografia, estados e ordem dos componentes são os do Figma. As diferenças vêm de três fontes: a escala de medidas da biblioteca, o que o app ainda não tem e a regra de só acrescentar à biblioteca.

**Medidas sem passo igual na escala** (o Figma mede em px; a biblioteca usa a escala do Tailwind e o raio do `index.css`):

1. O espaço entre os pontos de `Working dots` é de 4 px (`spacing/1`), e não de 3 px. Não há passo de 3 px. Os três pontos ocupam 23 px em vez de 21.
2. O raio de 8 px da `Reply quote` e do badge "Agent" virou `radius/sm` (7,2 px). Não há raio de 8 px: `radius/md` tem 9,6 px.
3. O badge "Agent" tem 1 × 6 px de padding no Figma. Aqui ele tem padding de 0 × 6 px e altura fixa de 20 px, o que dá o mesmo tamanho sem um passo de 1 px.

**Partes do Figma que o app ainda não tem.** As telas usam o esqueleto da Room do app, como as da #138 (`room-view.tsx`). Por isso ficam fora:

- da sidebar: Metis, Chats, a troca de workspace e a busca;
- do cabeçalho: o Context, o menu "…" e o Metis;
- do compositor: os botões de anexar, mencionar, ditar e "Write with AI".

O mesmo vale para outras duas partes:

- **`Work / Side panel header`, `Active=Activity`:** desenha só as abas que existem, Members (inativa) e Activity, sem Metis e Context. É o recorte que a variante `Active=Members` da #138 já fazia. A aba ativa usa `color/muted` sobre o painel branco, como em `Active=Members`. O Figma usa branco sobre um painel `color/muted`.
- **Resposta do agent:** a linha "2 sources" sob a resposta fica fora. As fontes da resposta são dos épicos #2 e #3, fora da proposta A.

**Ajustes das telas:**

- O título da Room é "Product launch", como na lista da sidebar. O cabeçalho do Figma escreve "Product Launch".
- Na tela "Scrolled up, line pinned", a linha presa fica no fluxo, entre a conversa e o compositor. No Figma, ela fica por cima da última mensagem, que aparece cortada. A posição e o aspecto da linha são os mesmos.

**A biblioteca só recebeu acréscimos.** Uma única mudança toca o que já existia. `Conversation / Message bubble` ganhou o eixo `Actor` do conjunto aprovado na #111 (`Actor=Self|Person|Agent`): as quatro variantes antigas passam a ser `Side=Start, …, Actor=Person` e `Side=End, …, Actor=Self`. Os ids, o desenho e as telas que as usam não mudam, como na entrada do eixo `Presence` em `People / Avatar` na #138.

Ficou de fora a aba Activity inativa que o Figma acrescentou às variantes Metis, Context e Members do `Work / Side panel header`. Ela mudaria `Active=Members` e as telas da #138. A decisão fica no pull request.

### Componentes migrados na biblioteca

| Componente | Variantes | Id na biblioteca |
| --- | --- | --- |
| `Conversation / Working line` | `State=One\|Several\|With queue\|Stopped\|Failed` × `Placement=Inline\|Pinned` | `working-line-<state>-<placement>` |
| `Work / Activity queue item` | `State=Working\|Working expanded\|Queued\|Done\|Stopped\|Failed` | `activity-item-<state>` |
| `Work / Activity queue` | `Queue=Epic 1\|Epic 4\|Stopped\|Failed` | `activity-queue-<queue>` |
| `Work / Side panel header` | `Active=Activity` (novo valor) | `side-panel-header-activity` |
| `Conversation / Message bubble` | `Actor=Agent` (novo valor; eixo novo nas variantes existentes) | `message-agent-default` |
| `Conversation / Reply quote` | `State=Default` | `reply-quote` |
| `Conversation / Run step` | `State=Done\|Current` | `run-step-done`, `run-step-current` |
| `Conversation / Step pulse` | `State=Default` | `step-pulse` |
| `Conversation / Working dots` | `State=Default` | `working-dots` |
| `People / Avatar` | `Kind=Agent` (novo valor), o avatar azul-claro do agent nos dois desenhos aprovados | `avatar-agent` |

O conjunto que o Figma tem só com uma variante leva `State=Default`, como `Room / Access log row`: o check exige variante. Os pontos e o pulso estão congelados num passo da animação, porque o `.pen` não tem animação. No código, os pontos pulsam em sequência (1,2 s) e ficam parados com movimento reduzido, como diz a descrição do Figma.

## Desenho novo: aceite do fundador pendente

Nada disto está nas telas da #103 nem da #111. Cada tela leva no nome "· pending founder approval", e cada componente está marcado como proposta em `build-lib.mjs`.

| Tela | O que propõe |
| --- | --- |
| ![](png/room-sidebar-agent-working-pending-founder-approval.png) `Room / Sidebar / Agent working` | O ponto de agent trabalhando na lista da sidebar, que o protótipo tem. São os mesmos três pontos da linha de trabalho, depois do nome, na cor da sidebar, enquanto algum agent tem um run naquela Room. Aqui aparecem na Room aberta e em "Design team" |
| ![](png/room-members-people-and-agents-pending-founder-approval.png) `Room / Members / People and agents` | O resumo "3 people · 2 agents" sob o cabeçalho do painel Members e as seções People e Agents (#17). Cada agent tem o avatar de agent, o nome com o badge "Agent", a descrição e o menu. Um agent arquivado leva também a marca "Archived". "Add agent" fica no título da seção, só para admins |
| ![](png/room-members-no-agents-yet-pending-founder-approval.png) `Room / Members / No agents yet` | A seção Agents vazia, com o texto da #17: "No agents yet. Add one to make it available to mention." |

| Componente novo (proposta) | Variantes | Para quê |
| --- | --- | --- |
| `Navigation / Room item` | `State=Default\|Active` × `Working=No\|Yes` | Uma Room da sidebar; até aqui, as telas a desenhavam à mão |
| `Room / Agent row` | `State=Default\|Active` | Um agent no painel Members, ao lado de `Room / Member row` |
| `Controls / Badge` | `Variant=Agent` (novo valor) | O badge "Agent" da #16 como variante própria |

**O badge "Agent".** O `Actor=Agent` aprovado já traz o badge, ao lado do nome, dentro do balão. Ele não foi redesenhado: virou a variante `Controls / Badge`, `Variant=Agent`, com o mesmo aspecto, e o balão passou a usá-la. A proposta é usá-la onde quer que um agent apareça, como pede a #16. Aqui ela aparece no painel Members.

### Perguntas para o fundador

1. Os pontos na sidebar aparecem para todos os membros da Room enquanto houver um run trabalhando nela? Proposta: sim, e só enquanto trabalha. Um run parado ou que falhou não marca a sidebar; o aviso fica na linha e no painel.
2. O resumo do painel conta os agents arquivados? Proposta: sim, porque eles continuam na Room (#16, #17).
3. A segunda linha do agent no painel é a descrição do catálogo (proposta) ou quem o adicionou?
4. `Active=Members` ganha a aba Activity inativa, como no Figma? Isso muda as telas da #138.
