# ADR-0122: A mensagem a um agent que está trabalhando entra no run dele no próximo passo, e volta à agenda se o run terminar antes de lê-la

Status: proposta
Data: 2026-11-13
Origem: launch pack aprovado pelo fundador em 2026-11-13 (fatia "Steering a working agent + receipts"). Emenda o ADR-0066 e o ADR-0097 no que diz respeito à mensagem que chama um agent ocupado.

## Contexto

Até aqui, uma pessoa que via o Atlas trabalhando num pedido e queria corrigir o rumo ("também confira o bug do Safari") só tinha duas saídas: parar o run (ADR-0071) ou mencionar o Atlas de novo, o que criava um segundo pedido na agenda da Room (ADR-0066). O segundo pedido só começava depois do primeiro terminar, e o primeiro terminava sem saber da correção. O fundador pediu que a mensagem chegue ao run que está trabalhando, no próximo ponto seguro, e que a Room mostre quando o agent a leu.

O ponto seguro existe dentro do turno do modelo: o loop do pi roda dentro da activity `generateReplyV3`, chamada após chamada, com as tools no meio. Um sinal do Temporal chega ao workflow, não à activity em curso. E a decisão "esta mensagem entra no run ou vira pedido novo" precisa ser tomada junto com a mensagem, sob a trava da Room, como os tetos do ADR-0066.

## Decisão

- **Steer.** A mensagem de uma pessoa que chama (por menção, pelo mesmo `selectAgentsToRun`) um agent com run `working` na Room, que ninguém parou, não cria run para esse agent: grava um `run_steer` (run, `seq` da mensagem, quem escreveu) na transação da mensagem, sob a trava da Room. Os outros agents chamados na mesma mensagem seguem para a agenda como antes. Run `queued` ou `awaiting_approval` não recebe steer: a mensagem vira pedido, como hoje.
- **Quem pode.** `canSteerRun` no `policy`: membro ativo da Room, como quem pode parar o run (ADR-0071), qualquer que seja quem pediu o run; nunca na conversa pessoal, onde o ADR-0097 continua valendo.
- **Leitura no próximo passo, pelo Postgres, sem sinal do Temporal.** A porta `AgentRuntime` ganha `takeSteering`. O adaptador do pi a chama no `finishTurn`, depois das tools de uma chamada (e também depois de uma chamada sem tools), só quando o run ainda pode fazer a próxima chamada (limites, gate de permissões, sem pausa de aprovação), e põe cada steer na fila de steering do pi (`steeringMode: "all"`), que entra antes da próxima chamada ao modelo como mensagem de pessoa. Com steer depois da resposta final, o pi faz mais uma chamada, e a resposta postada é o texto da chamada que o steer fez continuar seguido do texto dessa nova chamada (emenda da #1121, abaixo). `takeRunSteering`, sob a trava da Room e só com o run `working` e não parado, marca `read_at` e grava o evento `run.messages_read` (`runId`, `agentId`, `messageSeqs`; só ids) pelo `appendEvent`.
- **Nada se perde, nada responde duas vezes.** Na transação que encerra o run (`changeRunState`, `postRunReply`, `endStoppedRun`), sob a mesma trava, os steers não lidos viram pedido: um run por pessoa que os escreveu, com `triggerSeq` na última mensagem dela e pedido por ela (se ainda pode postar na Room), e `fallback_run_id` no steer. O lançamento vem depois do commit (`launchSteerFallbackRuns`), e a varredura do ADR-0034 cobre um lançamento perdido. Um steer tem `read_at` ou `fallback_run_id`, nunca os dois (check no banco). Diferente do ADR-0097, o Stop também devolve os steers à agenda: quem escreveu não pediu a parada.
- **Contexto repetido.** O contexto do run termina com os steers que ele já leu (do run, ou do run repetido no Try again), depois do pedido; uma tentativa repetida da activity, um redo do gate ou um Try again leem de novo o que o run já tinha lido.
- **Reenvio.** O reenvio de uma mensagem que virou steer não cria run para o agent que a recebeu.
- **Interface.** O composer, com a menção a um agent `working`, diz "Atlas will read this at the next step" e oferece "Stop and send": para o run pela rota do ADR-0071, sem confirmação, e só então envia a mensagem, que vira pedido novo porque o run já tem `stopped_by`. Abaixo da mensagem lida, "Read by Atlas", a partir do `run.messages_read`.

## Emenda de 2026-11-17 (#1121): a resposta que o steer fez continuar não se perde

No staging, um steer chegou depois da chamada que escreveu o post pedido. A chamada seguinte escreveu só um comentário sobre o ajuste, e o adaptador postava apenas o texto da última chamada: o post se perdeu. Agora o adaptador guarda o texto de cada chamada sem tools que um steer fez continuar e posta esse texto seguido do da última chamada, separados por uma linha em branco. Junto com os steers, o modelo lê que a resposta dele será postada como está e que deve responder só com o que muda ou acrescenta, sem reescrevê-la. Uma pausa por aprovação guarda esse texto no transcript, e a resposta que continua depois da decisão o posta primeiro. Quando a resposta termina sem texto a postar (limite, falha), ou quando o run descarta uma resposta pronta cuja última chamada passou de um limite, o run registra `run step text not posted` com o id do run e o tamanho do texto, nunca o conteúdo. O texto de uma chamada que pediu tools continua fora da resposta, como antes.

## Relação com a agenda da Room (ADR-0066)

O run que recebe o steer continua sendo o único run ativo do agent na Room; o steer não ocupa lugar na agenda nem conta no `AGENT_MAX_QUEUED_RUNS`. O run criado na volta à agenda entra como qualquer pedido, sem passar pelo teto da fila: é a garantia de que a mensagem aceita será respondida, e no máximo um por pessoa por run encerrado.

## Alternativas rejeitadas

- **Sinal ou update do Temporal ao workflow do run:** o ponto seguro está dentro da activity do turno do modelo; o sinal precisaria de outro canal até ela (consulta ao workflow a cada passo) e a decisão "steer ou pedido" ficaria fora da transação da mensagem, como a consulta rejeitada no ADR-0066.
- **Derivar o steer do log, como a mensagem pendente do ADR-0097:** a leitura e a volta à agenda precisam de um estado por mensagem e run (lido ou devolvido) que o log não tem sem reler tudo a cada passo.
- **Steer também no run que aguarda aprovação:** a geração seguinte leria o steer, mas um run negado ou expirado que termina sem gerar o devolveria; ficou para depois, com o mesmo desenho.

## Consequências

- Tabela `run_steer` e o evento `run.messages_read` (migration nova, contrato novo em `packages/contracts`).
- `AgentRuntime.takeSteering` (opcional); o `FakeAgentRuntime` ganha `willReadSteersAfter`.
- O teste `personal-pending-messages.int.test.ts` "in a Room each mention keeps its own run…" passou a esperar o steer: a segunda menção não lança run enquanto o primeiro trabalha, e ganha o seu quando ele termina sem lê-la.
- Não cobre: contagem de passos na linha de trabalho; steer em `awaiting_approval`; aviso "Atlas will read this" debaixo da mensagem já enviada antes da leitura.

## Como é conferido

- `packages/domain/src/modules/runs/run-steering.int.test.ts`: steer em vez de pedido, leitura com recibo, contexto refeito, volta à agenda pedida por quem escreveu, steer lido sem volta, mensagem depois do Stop vira pedido, reenvio, dois workspaces.
- `packages/domain/src/modules/policy/can-steer-run.unit.test.ts`; `packages/domain/src/adapters/pi/pi-agent-runtime.adapter.int.test.ts` (o steer chega à chamada seguinte do pi; nada é lido depois de uma chamada no limite).
- `apps/run-worker/src/workflows/steering.wf.test.ts`: no Temporal de teste, a mensagem no meio do run entra na chamada seguinte e na resposta; a mensagem que o run não leu ganha run próprio, que a lê; com o pi real e o OpenAI falso, o run que leu o steer depois de escrever a resposta posta a resposta seguida do ajuste (#1121).
- `apps/api/src/routes/room-steer.routes.int.test.ts` e `apps/web/src/components/agora/room-steering.test.tsx`.

## Em linguagem simples

Se o Atlas está trabalhando e você escreve para ele, ele lê a sua mensagem no próximo passo e a considera na resposta, sem abrir um pedido novo; a mensagem mostra "Read by Atlas". Se ele terminar antes de ler, a mensagem vira um pedido normal e é respondida depois. Se você prefere recomeçar, "Stop and send" para o trabalho atual e envia a mensagem como pedido novo.
