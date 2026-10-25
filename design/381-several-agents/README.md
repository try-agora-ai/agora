# #381 · Vários agents na Room: estados junto à menção, parar e a conversa que andou

Telas da [issue #381](https://github.com/try-agora-ai/agora/issues/381), do épico #4 (passos 4, 5 e 6 da Demonstração), no fluxo do pen.dev (ADR-0028): arquivos `.pen` feitos pelo editor sem interface (`pen interactive -o`), só com instâncias de `design/spike-pen/agora.lib.pen` e variáveis `$agora:`, revisados pelos PNG no pull request. A base é a Room como o app a monta (`room-view.tsx`) e como a [#17](../17-agents/README.md) a desenhou, com a linha working da [#176](../176-agent-working/README.md). O fluxo e as armadilhas estão em [`docs/research/pen-dev.md`](../../docs/research/pen-dev.md).

**Aceite do fundador: pendente** (épico #4, P14). Toda tela tem o nome terminado em "pending founder approval", e o `build.mjs` recusa tela sem a marca. A issue de código é a #392.

| Arquivo | Telas |
| --- | --- |
| `labels.pen` | Dois agents, um esperando o outro (`Two agents · One waiting`); três agents, com a Room no teto de 3 runs e o terceiro na fila (`Three agents · One queued`); um aguardando aprovação, com a conversa rolada até o pedido (`Awaiting approval · Scrolled up`); o mesmo agent chamado por duas pessoas (`Same agent · Queued`); o Owner que só lê (`Owner reading`); e a pergunta antes de parar (`Stop · Confirm`, `Stop · Stopping`) |
| `lines.pen` | A linha de parada depois de uma ação (`Stopped · After an action`) e sem nada feito (`Stopped · Nothing done`); o pedido retirado da fila (`Removed from queue`); a resposta com "· 4 newer messages" (`Answer · 4 newer messages`) e o clique que leva ao pedido (`Answer · Went to the request`) |
| `composer.pen` | As recusas do compositor: mais de 3 agents (`Composer · Too many agents`) e fila cheia (`Composer · Queue full`) |

Os PNG ficam em `png/<tela>.png` (escala 1), e os dos componentes novos em `png/components/` (escala 2).

## Como refazer

```console
$ node design/spike-pen/build-lib.mjs                  # a biblioteca, se mudou
$ node design/381-several-agents/build.mjs             # as telas, os PNG e os componentes
$ node design/spike-pen/check-pen.mjs design/381-several-agents/*.pen
```

A saída de cada sessão fica em `logs/<arquivo>.txt` (sem nenhuma linha `problem`) e a do check em `logs/check.txt`.

## Componentes (proposta)

| Componente | Variantes (ids) | Para quê |
| --- | --- | --- |
| `Conversation / Run label` | `State=Queued`, `Working`, `Waiting`, `Awaiting approval` × `Viewer=Member`, `Reader` (`run-label-…-member`, `run-label-…-reader`) | O estado do run ao lado do `@agent`, na mensagem do pedido: ícone, o estado (`-label`) e, para o membro ativo, o gesto (`-gesture`): "Stop" ou "Remove from queue". Em `Waiting`, a tela escreve o agent esperado sobre "@Analista" |
| `Conversation / System line` (novas) | `Event=Stopped` (`system-line-stopped`), `Event=Removed from queue` (`system-line-removed-from-queue`) | Quem parou qual agent e, embaixo, o que já tinha sido feito (`-done`); o pedido retirado da fila |
| `Conversation / Reply quote` (nova) | `State=Newer messages` (`reply-quote-newer`) | A referência ao pedido sobre a resposta, com quantas mensagens vieram depois dele (`-count`) |

As telas usam ainda `Conversation / Mention` (Agent, na mensagem e no compositor), `Conversation / Working line` (One, Several e With queue, Inline e Pinned), `Overlay / Dialog` (Alert, Small, Default e Submitting), `Room / Composer` (With mention button) e `Room / Read-only bar`.

## Regras do desenho

- **O rótulo fica ao lado de cada `@agent`** (P11), depois do badge "Agent", e some quando o run termina: o pedido volta a ser só o texto (as telas de `lines.pen`). É discreto, 12 px e muted, num fundo claro com borda, para não competir com o texto da mensagem.
- **Estados** (P13): "Queued" (o run ainda não começou: o agent atende outro pedido, ou a Room já tem 3 runs trabalhando, P1), "Working", "Waiting for @Analista" (espera outro run, P2) e "Awaiting approval". Quem aguarda aprovação não entra na linha working, porque não está trabalhando (P1); quem espera outro run entra.
- **Gestos** (P10): "Stop" em quem trabalha, espera outro run ou aguarda aprovação; "Remove from queue" em quem está na fila. Todo membro ativo os vê, quem pediu inclusive; o Owner que lê a Room sem ser membro vê só o estado, como vê a Room sem o compositor.
- **Parar pergunta antes** (`docs/DESIGN.md`, "Ação destrutiva"): parar o trabalho de outra pessoa não se desfaz, então "Stop" abre um Alert, "Stop Atlas?", que diz que nada da resposta é postado e que o que já foi feito em outras tools continua feito. Enquanto uma ação em curso termina antes da parada (P10), o Alert fica em Submitting com "An action already running in another tool finishes first." "Remove from queue" não pergunta: o pedido pode ser mandado de novo.
- **A linha de parada** (P10) diz quem parou e, embaixo, o que já tinha sido feito ("Created an issue in Linear") ou "Nothing had been done in other tools.". Nunca mostra nada da resposta retida, nem o parcial escrito antes da parada; sem Try again, como no cancelado (ADR-0040). A linha "Atlas was stopped before finishing · nothing was posted" de hoje (#37) não aparece para uma parada por pessoa: a linha de sistema a substitui.
- **A linha working com vários agents** ("Several", #349): os nomes como no código de hoje ("Analista and Redator", e de três em diante "Atlas, Analista and 1 more") e "are working"; quando um espera outro, "· Redator is waiting for @Analista". "View" fica desligado, como no código, até o painel Activity (#103).
- **A conversa que andou** (P11): a resposta continua no fim do log (ADR-0010), com a referência ao pedido e "· 4 newer messages" quando houve mensagens entre os dois. O clique rola até o pedido e o marca por um momento com o fundo `accent`.
- **Recusas do compositor** (P1): a mensagem inteira é recusada, o rascunho fica, o compositor fica vermelho e o motivo vem acima dele, como na menção recusada da #17.

## Textos

| Onde | Textos |
| --- | --- |
| Rótulos | "Queued", "Working", "Waiting for @Analista", "Awaiting approval"; gestos "Stop", "Remove from queue" |
| Linha working | "Analista and Redator", "Atlas, Analista and 1 more", "are working · Redator is waiting for @Analista", "Redator", "Atlas", "is writing…", "is working · 1 waiting", "is working · 5 waiting" |
| Parar | "Stop Atlas?", "Atlas stops now and nothing of its answer is posted. What it already did in other tools stays done.", "An action already running in another tool finishes first.", "Cancel", "Stop" |
| Linhas de sistema | "Ana Souza stopped Atlas.", "Created an issue in Linear", "Nothing had been done in other tools.", "Ana Souza removed the request to Atlas from the queue." |
| Resposta | "Ana Souza", "summarize the launch risks", "· 4 newer messages" |
| Compositor | "Mention up to 3 agents in one message.", "Atlas already has 5 requests waiting here. Try again when one finishes." |

Os nomes de agent (Analista, Redator, Atlas, Scribe) e de pessoa são da amostra; Analista e Redator vêm da Demonstração do épico #4.

## Testes

`scripts/design-generators.test.mjs` desenha cada arquivo com o pen.dev em memória e lê também o `.pen` versionado, e confere, para cada estado pedido, a instância, que ela está visível e o texto que mostra: os rótulos e os gestos ao lado de cada menção, o Owner sem gestos e sem compositor, a linha working, a pergunta antes de parar, as linhas de parada e de fila sem resposta de agent, a referência com as 4 mensagens no meio e o pedido marcado, e as recusas com o rascunho guardado. Um último teste exige que todo texto visível das telas, inclusive o dos componentes que elas põem, esteja na lista fechada da #381: um trecho da resposta retida falha ali. `scripts/check-pen.test.mjs` confere as 8 variantes do `Run label`.

## Limites conhecidos

- **Sem o cartão de aprovação da #380.** O cartão (pull request #399) ainda não está na biblioteca de `development`. Em `Awaiting approval · Scrolled up`, a conversa está rolada até o pedido, e o cartão fica abaixo, fora da vista (por isso a linha working está fixada sobre o compositor). Em `Stopped · After an action`, o cartão aprovado e feito ficaria entre o pedido e a linha de parada, onde o `approval.requested` entrou, e não foi desenhado; a #392 o põe onde a #380 desenha. Quem fizer merge da segunda das duas regera a biblioteca (`build-lib.mjs`) e os PNG de componentes, porque as duas acrescentam linhas a `lib/conversation.mjs`.
- **"Not needed: Ana Souza stopped Atlas."**, o pedido de aprovação de um run parado (P10), é um estado do cartão da #380 e fica lá.
- **Fila cheia:** os 5 pedidos que esperam Atlas estão acima, fora da vista; a linha working diz "5 waiting".
- **Uma ação por parada.** Com mais de uma ação feita, a #392 lista uma por linha embaixo de "Ana Souza stopped Atlas."; não há tela com duas.
- **Sem foco de teclado nem hover** nos gestos e na referência; seguem os links e o `ReplyQuote` de hoje.
- **A marca do pedido** depois do clique empurra o balão 8 px para dentro; o tempo que ela dura fica com a #392.
- Sem tela estreita, como as outras telas da Room desenhadas no pen.dev.
