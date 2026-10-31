# ADR-0035: A resposta do run fica retida no workflow e entra na Room com o done, numa transação, e a indicação de escrita é efêmera e renovada pelo heartbeat

Status: proposta; emendada (ADR-0054, ADR-0056, ADR-0068: o passo `waiting_for_run`, com o agent esperado, renovado enquanto a espera dura; ADR-0069; #522: os passos do modelo e do gate)
Data: 2026-10-16
Origem: #19 (e as decisões do orquestrador de 2026-10-16 na issue: revalidar o acesso antes de gerar e de postar; responder sucesso quando a mensagem foi gravada e o lançamento falhou). Emendado pela #320 (2026-10-23): a indicação de escrita leva o passo do run, hoje só a busca na Library, e o tempo desde que ele começou.

## Contexto

O run da #18 gera a resposta inteira numa activity e a devolve ao workflow. A #19 leva essa resposta à Room: ela não pode aparecer aos poucos, precisa passar por um ponto de checagem (o gate, que no épico 1 libera tudo) e nunca pode entrar duas vezes, mesmo que a activity de post seja repetida ou que o worker caia depois do commit. Enquanto o run trabalha, quem lê a Room vê "Atlas is writing…", sem nada no log. O run age em nome de quem pediu, e essa pessoa pode sair da Room, ou o agent ser tirado dela, enquanto o modelo gera.

## Decisão

- **A resposta fica retida no workflow.** O texto volta da activity do modelo ao workflow (o histórico do Temporal é o buffer do run) e só sai dali para a activity de post. Nada parcial vai ao navegador nem ao log.
- **Um ponto único de checagem.** `checkBeforePost(run, resposta)` (`packages/domain/src/modules/runs/check-before-post.ts`) devolve `release` ou `hold`, e só `postRunReply` o chama (e, desde o ADR-0069, `requestApproval`, o pedido de aprovação, o segundo escritor como agent). No épico 1 ele sempre libera. Um teste de unidade confere que nenhum outro arquivo do produto grava um evento com autor `agent` e que o post chama a checagem antes de gravar.
- **Mensagem e done na mesma transação.** `postRunReply` grava o `message.posted` do agent (`author_type = agent`, payload `{ text, replyToSeq }`) pelo `appendEvent`, e o passo `change` dessa mesma escrita leva o run de `working` a `done` com `outcome = posted`. O `event_id` é `nameBasedUuid("run.reply:<run_id>")`. Repetir o post encontra o run já `done` (ou, em corrida, o evento já gravado) e não grava nada. O `run.state_changed` done vem logo depois, com o `event_id` próprio do estado, e é escrito uma vez quem quer que o repita.
- **Revalidação antes de gerar e de postar.** Antes de chamar o modelo, e de novo sob o lock da Room no post, o run confere que quem pediu ainda lê a Room (`canReadRoom`, que inclui o Owner) e que o agent ainda está nela. Emendado pelo ADR-0054: quem pediu pode estar suspenso na Room (`canRunAnswerFor`); o run continua e só o removido o para. Se não, o run vai a `done` sem postar e o motivo fica em `run.outcome` (`requester_lost_access`, `agent_not_in_room`; `held` para o gate), sem conteúdo. Um agent arquivado no catálogo continua na Room e o run em curso termina normalmente (#16).
- **`run.outcome`.** Coluna nova, anulável: vazia enquanto o run não termina e nos runs terminados antes da #19. Um check garante que só um run `done` a tem, com um dos quatro valores.
- **Indicação de escrita efêmera.** `startAgentWriting`, `renewAgentWriting` e `stopAgentWriting` (`room-live.ts`) guardam no Valkey um conjunto com expiração por Room (`agent-writing:<room>`), com uma entrada por run (`<agent>:<run>`), válida por 10 s. A mudança de estado para `working` liga a indicação, o `done` a desliga, e a activity do modelo a renova no mesmo relógio do heartbeat (2 s por padrão). Uma renovação que encontra a entrada vencida grava o log "agent writing signal expired before the run ended" e a recria. O gateway entrega a indicação como `room.typing` com autor `agent`, a todos que leem a Room. Falha do Valkey não derruba o run: a indicação é um extra, e a resposta entra mesmo assim.
- **O passo do run na indicação (#320).** Enquanto a tool `search_library` roda, `startAgentStep` e `endAgentStep` (`room-live.ts`) guardam no Valkey um segundo conjunto com expiração por Room (`agent-step:<room>`), com uma entrada `<agent>:<run>:<passo>:<início>` por passo. O passo só aparece enquanto a entrada de escrita do mesmo run está viva, então não precisa de renovação: um worker que morre o apaga junto com a indicação. A expiração própria, de 60 s, só limita um passo cujo fim se perdeu (Valkey fora naquele instante). Buscas simultâneas do mesmo run dividem um passo, do primeiro início ao último fim. O gateway entrega o passo no `room.typing`, no autor `agent`, como `step: { kind: "searching_library", elapsedMs }`: o tempo vai medido pelo relógio do servidor no envio, e o navegador conta dali, sem depender do relógio dele. Só o tipo do passo viaja; a consulta nunca sai da activity (ADR-0014), e nada entra no log da Room. Emenda da #522 (2026-10-31): a geração também marca os seus passos, pelos eventos de tempo do provedor (`onModelTiming`) e nunca pelo que o modelo escreve: `waiting_for_model` de cada chamada ao modelo até o primeiro token, `writing` do primeiro token até o fim da chamada, e `writing_again` em toda a geração que vem depois de o gate pedir para refazer (há um `gate.redone` do run no log de auditoria); entre as chamadas, enquanto uma tool roda, vale o passo dela. O post marca `checking_reply` enquanto o gate decide, sob o lock da Room. Os passos são gravados em ordem pela própria geração, renovados a cada 20 s enquanto o modelo dá sinal de vida, e um passo encontrado vencido na renovação é registrado no log (`agent step expired before it ended`, só com ids e o tipo) e gravado de novo. Nada parcial vai ao navegador nem ao log: nem trecho da resposta, nem o tamanho dela, só o tipo do passo e o tempo; o workflow do run não muda.
- **Lançamento que falha não falha a mensagem.** Com a mensagem gravada, a rota responde sucesso mesmo que o lançamento imediato no Temporal falhe; o run fica `queued` e o varredor do Run Worker o relança (ADR-0034). O reenvio do cliente também relança.

## Alternativas rejeitadas

- **Postar e depois mudar o run para done em transações separadas, com o done como prova do post:** se o worker cai entre as duas, a repetição precisa descobrir se a mensagem já existe; o `event_id` determinístico resolve, mas a revalidação de acesso, que roda antes de procurar o `event_id` (ADR-0030), poderia recusar uma repetição de algo já postado e gravar o motivo errado. Na mesma transação, o estado do run diz sozinho se o post aconteceu.
- **Gravar a indicação de escrita no log como evento:** a issue proíbe; o log é o que todos leem para sempre, e a indicação dura segundos.
- **O passo como evento da Room, ou no Postgres (#320):** o log é para sempre e o passo dura segundos, como a própria indicação.
- **Mandar a hora de início do passo em vez do tempo passado (#320):** o navegador mediria contra o próprio relógio, que pode estar adiantado ou atrasado em minutos.
- **Ligar a indicação ao estado `working` do run no Postgres:** um worker que morre deixaria a indicação ligada até o aviso de run parado. A expiração no Valkey a apaga em até 10 s.
- **Uma entrada por agent, sem o run:** com dois runs do mesmo agent ao mesmo tempo (o épico 1 deixa), o primeiro a terminar apagaria a indicação do outro.
- **Guardar o motivo do fim só no log do processo:** a decisão do orquestrador pede o motivo no registro do run, e o log do processo não é lido pelo produto.

## Consequências

- Mudança no workflow `agentRunWorkflow` (a activity `markRunDone` deu lugar a `postReply` e `endRun`) sem `patched()`: a #18 acabou de entrar e o repositório não tem pipeline que implante o Run Worker, então não se espera execução aberta. Uma execução aberta da versão anterior, se houver, falha no replay e precisa ser encerrada.
- O workflow devolve só como o run terminou (`{ outcome }`), não mais o texto.
- O épico 3 troca o corpo de `checkBeforePost` e acrescenta a versão das permissões ao post (G4 e G5 do modelo), sem mudar quem o chama. Emenda do ADR-0056 (#305): `checkBeforePost` recebe a versão vigente e passa a rodar no `authorize` do `appendEvent`, sob a trava da Room, e pode pedir que a geração seja refeita (`redo`); o workflow mudou com `patched()`.
- A expiração de 10 s e a renovação a cada heartbeat são valores iniciais, a calibrar.

## Como é conferido

- `packages/domain/src/modules/runs/post-run-reply.int.test.ts`: post repetido e cinco posts simultâneos gravam uma mensagem e um done; a resposta entra no fim com `replyToSeq`; pessoa removida e agent tirado da Room terminam o run sem postar; agent arquivado posta; outro workspace não encontra o run; a indicação liga no `working` e desliga no fim.
- `packages/domain/src/modules/runs/only-check-before-post.unit.test.ts`: só `postRunReply` grava como agent, e chama `checkBeforePost` antes.
- `packages/domain/src/modules/rooms/agent-writing.int.test.ts`: membros e Owner leitor veem a indicação; dois runs do mesmo agent mostram o agent uma vez; a expiração e a renovação vencida, com o log; o passo aparece com o início enquanto o run escreve, some no fim e não aparece de um run que parou de escrever (#320).
- `packages/domain/src/modules/runs/run-library-tools.int.test.ts`: durante a `search_library` a Room vê a busca, sem a consulta, e nada entra no log (#320).
- `apps/api/src/routes/room-runs.routes.int.test.ts` e `apps/web/src/components/agora/room-agent-reply.test.tsx`: o `room.typing` leva o passo com o tempo passado, e a linha diz "Atlas is searching the Library · 0:18" e conta os segundos (#320).
- `apps/run-worker/src/workflows/worker-failure.wf.test.ts` e `agent-run.wf.test.ts`: matar o worker durante a geração resulta numa única resposta na Room; agent tirado da Room antes ou durante a geração não posta.
- `apps/run-worker/src/activities/post-reply.int.test.ts`: a activity de post chamada duas vezes grava uma mensagem.

## Quando rever

No épico 3, quando o gate passar a segurar respostas de verdade e o post depender da versão das permissões; ou quando a indicação precisar de mais passos que a busca, ou do título do documento lido (o desenho da #176 tem "is reading Launch brief · 0:18").

## Em linguagem simples

A resposta do agent fica guardada no serviço que executa o trabalho até estar pronta. Ela entra na conversa de uma vez, junto com a marca de que o trabalho terminou, e se essa etapa for repetida nada entra duas vezes. Antes de pensar e antes de responder, o agent confere se quem pediu ainda pode ver a Room; se não, ele para sem responder e anota o porquê. Enquanto trabalha, todos veem "Atlas is writing…", um aviso que se apaga sozinho em alguns segundos se o serviço cair. Enquanto o agent busca nos documentos, o aviso vira "Atlas is searching the Library · 0:18", sem dizer o que ele procura.
