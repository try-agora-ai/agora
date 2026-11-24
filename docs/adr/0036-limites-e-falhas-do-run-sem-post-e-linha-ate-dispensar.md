# ADR-0036: O run conta o que gastou nos detalhes do heartbeat, para antes da chamada seguinte ao modelo e termina sem postar, e a Room mostra a linha até alguém dispensar

Status: proposta; emendada pelo ADR-0040 (a linha diz "couldn't respond", com uma frase por limite e sem o motivo da falha, e Try again; o `reason` sai do `run.state_changed` de `failed`) e pelo ADR-0069 (uma geração pausada numa escrita continua pela transcrição, e os limites contam através da pausa) e pelo [ADR-0151](0151-debito-admissao-e-parada-por-falta-de-creditos.md) (o limite `credit_limit`, quando o workspace fica sem créditos)
Data: 2026-10-16
Origem: #20 (decisões do fundador na rodada 3 da #103, repetidas no comentário "Design aprovado e promovido" da #20)

## Contexto

Todo run precisa terminar sozinho: 64 passos, 30 minutos de trabalho ativo e cerca de US$ 5 de custo, e o provedor de modelos pode falhar. A geração roda numa activity do Temporal que pode ser repetida e cujo worker pode morrer (ADR-0034); o pi não retoma uma geração interrompida. O desenho aprovado diz que, ao parar no limite ou falhar, nada é postado na conversa, e a Room mostra uma linha, para todos, até alguém dispensar; Dismiss fica para quem pediu e para os admins da Room.

## Decisão

- **O gasto do run viaja nos detalhes do heartbeat.** A activity do modelo manda `{ steps, activeMs, costMicroUsd }` em cada heartbeat e, ao começar, lê o da tentativa anterior (`context.info.heartbeatDetails`). Um passo é uma chamada ao modelo, falha incluída; o tempo ativo é o da tentativa, do começo dela, sem as esperas entre tentativas; o custo soma o `usage` de cada chamada. O heartbeat por relógio soma ao último gasto conhecido o tempo trabalhado desde então: uma chamada ao modelo pode durar vários heartbeats sem terminar, e um worker morto no meio dela não devolve esse tempo ao run.
- **O custo é contado em inteiros, em milionésimos de dólar.** O limite (`maxCostMicroUsd`), o gasto do heartbeat (`costMicroUsd`) e as comparações são inteiros; o dólar só aparece na borda: `RUN_MAX_COST_USD` é convertido ao ler a configuração, e o custo de cada chamada que o provedor informa (`usage.costUsd`) é arredondado ao milionésimo mais próximo ao entrar no gasto. Somado em dólar, em ponto flutuante, 25 chamadas de US$ 0,20 davam 5.000000000000002 e uma resposta exatamente no teto de US$ 5 era descartada. O arredondamento por chamada erra no máximo meio milionésimo de dólar por chamada, muito abaixo de qualquer teto.
- **A checagem é antes de cada chamada ao modelo.** A porta `AgentRuntime` ganha `afterModelCall(usage) => boolean`: o adaptador do pi a chama no `finishTurn`, e um "não", com o agent ainda querendo seguir, encerra o laço antes da chamada seguinte (`kind: "stopped"`). As contas ficam em `run-budget.ts`, funções puras.
- **A resposta que passou de um limite é descartada.** A checagem antes da chamada não vê o que a própria chamada gasta: a última pode levar o run além do custo ou do tempo ativo e ainda terminar com texto. Ao fim, o run compara o gasto com os limites (`passedLimit`); passou de um (gastar exatamente até ele não é passar, como o 64º passo), a resposta não entra na Room e o run termina `limit_reached` com esse limite. O dinheiro dessa chamada já foi gasto; o que se evita é tratar como resposta normal o que o teto não cobria, e o desfecho fica o mesmo de qualquer limite.
- **No limite, nada é postado.** O run vai de `working` a `limit_reached`, com o limite (`step_limit`, `active_time_limit`, `cost_limit`) em `run.outcome` e no `run.state_changed`. Saem a resposta forçada e o aviso "I stopped here…" do texto original da issue.
- **Na falha, nada é postado.** A activity lança `ModelUnavailable` (429, 5xx, rede), repetida com espera dobrando a partir de `RUN_MODEL_RETRY_INITIAL_MS` (2 s) até `RUN_MODEL_MAX_ATTEMPTS` (4), ou `ModelRefused` (400, 401, 404), não repetida. Esgotadas as tentativas, o workflow classifica a falha (`model_unavailable`, `model_refused`, `timeout`, `unexpected_error`) e termina o run em `failed` por uma activity, sem falhar o workflow. A linha de sistema "Atlas couldn't respond…" do texto original sai.
- **A rede de segurança é um escopo com tempo no workflow.** A geração roda em `CancellationScope.withTimeout(RUN_MAX_DURATION_MS)` (45 min, maior que o tempo ativo, o que a configuração confere); vencido, o escopo é cancelado, a chamada ao modelo para, e o run termina `failed` com `timeout`. Um cancelamento do próprio workflow não é tratado aqui: fica para a #37.
- **Dispensar é um evento da Room e uma marca no run.** `dismissRun` grava `run.dismissed` (autor: quem dispensou) pelo `appendEvent` e marca `run.dismissed_at` e `dismissed_by` na mesma transação, sob o lock da Room; quem pode é decidido por `canDismissRun`. O evento chega a todos pelo SSE; a marca alimenta `GET /rooms/:roomId/runs/attention`, que a web lê ao abrir a Room para mostrar também as linhas mais antigas que a página do log.

## Alternativas rejeitadas

- **Contadores numa tabela do Postgres, gravados a cada passo:** uma escrita por chamada ao modelo, e uma tentativa que morre entre a chamada e a escrita perde o passo do mesmo jeito. Os detalhes do heartbeat já são duráveis e já são enviados.
- **Publicar a resposta que passou do teto, com o limite registrado:** o épico 1 diz que o teto de custo não pode ser ultrapassado, e a issue diz que, atingido um limite, nada é postado; publicar daria ao run que passou do teto um desfecho melhor que ao que parou nele, e a Room não veria nenhuma linha de limite.
- **Prever o custo da chamada seguinte (tokens máximos vezes o preço) e não fazê-la se puder passar do teto:** pararia cedo demais quase sempre, porque o máximo de tokens fica longe do uso real; fica como melhoria se o descarte acontecer com frequência.
- **Contadores no estado do workflow:** o workflow só vê o fim da activity; os passos de uma tentativa que morreu nunca chegariam a ele.
- **Manter a resposta forçada com aviso no limite e a mensagem de sistema na falha (o texto original da #20):** contraria a decisão do fundador ("nada é postado na conversa").
- **`workflowExecutionTimeout` como rede de segurança:** o servidor encerra o workflow sem deixar nenhum passo rodar, e o run ficaria `working` para sempre.
- **Dispensar só na marca do run, sem evento:** os outros membros não saberiam pelo SSE e a linha ficaria na tela deles até recarregar.
- **A lista de runs a dispensar dentro de `GET /rooms/:roomId`:** o módulo `rooms` não importa `runs`, e a rota teria de chamar dois casos de uso.

## Consequências

- O workflow `agentRunWorkflow` mudou sem `patched()`, como no ADR-0035. O Run Worker está implantado no staging desde 2026-10-16 (#189), e a mudança sem `patched()` vale só porque o staging é descartável: uma execução aberta da versão anterior falha no replay. No merge, o orquestrador confere no log do worker do staging se houve erro de não determinismo e encerra no Temporal do staging as execuções abertas, se for preciso. Em produção, uma mudança assim pede `patched()`.
- Uma resposta cuja última chamada passou do teto é paga e descartada; a pessoa vê a linha de limite e menciona o agent de novo.
- `run.state_changed` e a lista de tipos de evento só cresceram: `limit_reached` e `failed` levam `reason` e `requestedBy`, e há o tipo novo `run.dismissed`. Leitores antigos de `done` não mudam.
- Com o pi sem tools (épico 1), cada tentativa é uma chamada só: o limite de passos só para um run de verdade quando houver tools, ou quando as tentativas somarem passos.
- O uso de uma chamada abortada (zerado no pi) e o stream travado continuam como estão: são da #37, que lê os mesmos detalhes do heartbeat.

## Como é conferido

- `apps/run-worker/src/workflows/run-limits.wf.test.ts`: limite de passos 2, custo e tempo ativo reduzidos terminam em `limit_reached` sem postar; a resposta cuja última chamada passa do custo termina `cost_limit` sem postar, e as que chegam exatamente ao limite de passos e ao teto de custo padrão (25 chamadas de US$ 0,20) são postadas; falha persistente termina em `failed` depois de 4 tentativas; recusa não é repetida; a política de retry é 4 tentativas a partir de 2 s, dobrando; a rede de segurança termina em `failed` com `timeout`.
- `apps/run-worker/src/workflows/worker-failure.wf.test.ts`: matar o worker com três passos feitos deixa ao seguinte só os que faltam, e o mesmo vale para o custo; matar o worker no meio de uma chamada ao modelo que já passou do tempo ativo deixa o seguinte no limite, sem chamar o modelo.
- `packages/domain/src/modules/runs/run-budget.unit.test.ts` (o limite atingido e o limite passado; 25 chamadas de US$ 0,20 gastam exatamente US$ 5; o arredondamento do custo de cada chamada) e `apps/run-worker/src/config.unit.test.ts` (o teto em dólares vira milionésimos inteiros), `run-state.int.test.ts`, `post-run-reply.int.test.ts` (a indicação de escrita some), `dismiss-run.int.test.ts`; `packages/domain/src/modules/policy/can-dismiss-run.unit.test.ts`.
- `apps/api/src/routes/room-runs.routes.int.test.ts` e `apps/web/src/components/agora/room-run-attention.test.tsx`.
- O adaptador do pi parando o laço com tool results pendentes: só revisão, porque o épico 1 não registra tools.

## Quando rever

Quando entrarem as tools (o limite de passos passa a valer de verdade), quando o painel Activity trouxer o Try again e a contagem "12 of 12 steps", ou quando a #37 definir o desfecho do cancelamento.

## Em linguagem simples

Cada pedido a um agent tem um teto de passos, de tempo e de custo. O serviço que executa o trabalho anota quanto já gastou de um jeito que sobrevive à queda de um servidor, e para antes de passar do teto. Se o agent para no limite ou o provedor de IA não responde depois de algumas tentativas, nada entra na conversa: aparece uma linha curta dizendo que o agent parou ou não conseguiu, para todos, até quem pediu ou um admin dispensá-la. O risco é um pedido parar sem resposta; nesse caso a pessoa menciona o agent de novo.
