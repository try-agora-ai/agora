# #22 · Manage → Runs

Tela da [issue #22](https://github.com/try-agora-ai/agora/issues/22), no fluxo do pen.dev (ADR-0028), como as da [#21](../21-owner-rooms/README.md): um arquivo `.pen` feito pelo editor sem interface (`pen interactive -o`; o MCP do pen.dev estava fora do ar), só com instâncias de `design/spike-pen/agora.lib.pen` e variáveis `$agora:`, revisado pelos PNG no pull request. O fluxo e as armadilhas estão em [`docs/research/pen-dev.md`](../../docs/research/pen-dev.md).

**Aceite do fundador: pendente.** A tela foi implementada sobre este desenho no mesmo pull request, como na #21 e na #179; diferença que o fundador pedir volta para o `.pen` e para o código.

| Arquivo | Telas |
| --- | --- |
| `runs.pen` | Manage → Runs: a lista com o total do período (`Manage / Runs / Default`), o filtro de estado aberto (`State filter open`), a lista filtrada (`Filtered by state`), o período sem runs (`Empty`) e a falha ao carregar (`Load failed`) |

Os PNG ficam em `png/<tela>.png` (escala 1), e o do componente novo da biblioteca em `png/components/` (escala 2).

## Como refazer

```console
$ node design/spike-pen/build-lib.mjs           # a biblioteca, se mudou
$ node design/22-runs/build.mjs                 # as telas, os PNG e o componente
$ node design/spike-pen/check-pen.mjs design/22-runs/*.pen
```

A saída de cada sessão fica em `logs/runs.txt` (sem nenhuma linha `problem`) e a do check em `logs/check.txt`.

## Componente novo (proposta)

Entrou no fim de `build-lib.mjs`, sem mudar nenhum componente existente:

| Componente | Variantes (ids) | Para quê |
| --- | --- | --- |
| `Agents / Run row` | `State=Default` (`run-row-default`) | Um run: o agent (`-agent-name`) com a versão e o modelo (`-model`), a Room (`-room-name`), quem pediu (`-requester-name`), a duração (`-duration-text`), os passos (`-steps-text`), os tokens de entrada e de saída (`-tokens-text`), o custo estimado (`-cost-text`) e o estado: um Badge (`-badge`; Secondary para Done, Outline para Queued, Working e Stopped, Destructive para Failed) e, quando parou ou falhou, o motivo (`-reason`, desligado nos outros) |

Os filtros usam `Controls / Select` e o popover de `Overlay / Menu item` da #21; a falha, `Feedback / Notice` (Variant=Error); "Load more", `Controls / Button` (Outline).

## Regras do desenho

- **Só para Owners.** "Runs" é o terceiro item de Manage, depois de Members e All rooms. Quem não é Owner não vê Manage, e o endereço direto abre Work, como em All rooms.
- **Nada da conversa.** Cada linha mostra ids, nomes, contagens e estado: nunca o texto da mensagem que pediu o run nem o da resposta.
- **O total é do período, não da página.** "Estimated cost" soma todos os runs que passam nos filtros, com quantos são e o período; a lista vem em páginas, a mais recente primeiro, e "Load more" traz a seguinte.
- **Filtros.** Período (Today, Last 7 days, Last 30 days), Room, agent e estado (Done, Working, Queued, Stopped, Failed). Mudar um filtro recarrega a lista e o total.
- **O custo é estimativa.** Calculado dos tokens que o provedor informa e da tabela de preços do modelo; a descrição da página diz isso.
- **Estado e motivo.** Done, Working, Queued; Stopped com o limite ("step limit", "active time limit", "cost limit"); Failed com o motivo ("model unavailable", "model refused", "timeout", "unexpected error"). Um run em andamento ainda não tem duração ("—").

## Textos

| Tela | Textos |
| --- | --- |
| Cabeçalho | "Runs", "Every run of an agent in Acme: who asked for it, how long it took and what it cost. Costs are estimates, from the tokens the model's provider reports and the model's prices." |
| Total | "Estimated cost", "$5.06", "38 runs · Oct 10 – Oct 16" |
| Filtros | "Last 7 days", "All rooms", "All agents", "All states" |
| Colunas | "Agent", "Room", "Asked by", "Duration", "Steps", "Tokens", "Cost", "State" |
| Vazio | "No runs in this period." |
| Falha | "Couldn't load the runs. Try again." |
| Paginação | "Load more" |

## Limites conhecidos

- Sem detalhe do run (clicar na linha não abre nada) e sem link para o trace: ficam para quando houver pedido.
- Os filtros de Room e de agent abertos não foram desenhados: são o mesmo popover do filtro de estado, com as Rooms e os agents do workspace.
- O formato dos números (tokens em "k" e "M", custo com quatro casas, duração em "1m 12s") é do desenho; o código segue.
- Como na #21, tipografia e larguras são literais, e a tela não tem sombra.

## Implementado

A captura do app (`implemented/`, 1440×900, `bun run dev` com `DEV_SIGN_IN=true`, entrando como a Owner Ana Lima, com runs reais pedidos por menções e o modelo respondido pelo OpenAI falso de `scripts/smoke-fake-openai.mjs`; o run Failed veio com o falso desligado) fica ao lado do PNG aprovado, como pede o ADR-0028:

| Captura | PNG do desenho | Componente |
| --- | --- | --- |
| `implemented/manage-runs-default.png` | `png/manage-runs-default.png` | `Agents / Run row` → `run-row.tsx`; `Controls / Select` → `filter-select.tsx`; a página em `workspace-runs.tsx` |

O OpenAI falso responde com 10 tokens de entrada e 1 de saída: o custo de cada run é de poucos milionésimos de dólar e aparece como "$0.0000" com as quatro casas do desenho; o total, abaixo de um dólar, também leva quatro casas ("$0.0001").
