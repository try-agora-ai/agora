# ADR-0123: Routines disparam por Temporal Schedules ou webhook e pedem o run em nome de quem criou

Status: proposta (launch pack, aprovado pelo fundador em 2026-11-13)
Data: 2026-11-13
Origem: launch pack inspirado no agentes.chat; esboço do épico #529 (proatividade agendada com Triggers).

## Contexto

O Ágora só chamava um agent quando uma pessoa o mencionava na Room. O lançamento pede Routines: um pedido a um agent numa Room que se repete num horário (cron com fuso) ou chega por um webhook, com "Run now", pausa, histórico e pausa automática quando falha seguidas vezes. O `roomScheduleWorkflow` é a agenda dos runs da Room (ADR-0066), não um relógio. O #529 já dizia que o agent posta "com quem agendou como quem pediu".

## Decisão

- **Módulo `routines` no domínio**, com as tabelas `routine` e `routine_firing`. A Routine é do workspace, aponta um agent e uma Room, guarda as instruções, o gatilho (`schedule` com `cron` de cinco campos e `timezone` IANA, ou `webhook`), o estado (`active`, `paused` com `paused_reason` `manual` ou `failing`, ou `deleted`, que marca e guarda, ADR-0024) e quem criou. Do token do webhook só se guarda o SHA-256.
- **O disparo é uma mensagem de quem criou, marcada com a Routine.** Cada disparo chama `postMessageAndRequestRuns` com a sessão reconstruída de quem criou (o papel lido agora) e a menção ao agent: o run passa pela mesma agenda, gates, aprovações, limites e caps de uma menção feita à mão. O `message.posted` ganha, por adição, `payload.routine = { id, name }`, que a Room mostra como "via Routine". Um autor novo (`routine`) no evento foi rejeitado: mudaria todo leitor do log e a regra de quem pediu o run.
- **Permissões no `policy`:** `canCreateRoutine` (quem poderia mencionar o agent na Room: membro ativo de Room compartilhada não arquivada, com o agent nela e não arquivado); `canManageRoutine` (quem criou e o Owner veem, pausam, retomam e apagam); `canEditRoutine` (só quem criou edita, roda agora e troca o token, porque tudo sai em nome dele). Quem não pode ver recebe 404. A cada disparo, `postMessage` decide de novo, sob a trava da Room, se quem criou ainda pode pedir.
- **Relógio: Temporal Schedules.** Cada Routine de horário é um Schedule (`schedule_routine_…`), salvo pela porta `RoutineScheduler` (adaptador em `adapters/temporal/`, ADR-0034), que inicia `routineFireWorkflow` só com ids, com sobreposição `SKIP` e janela de recuperação de um minuto. O Postgres é a fonte da verdade: a activity relê a Routine antes de mandar qualquer coisa, e o Run Worker repõe todos os schedules a cada cinco minutos (`syncRoutineSchedules`), o caminho seguro de um save que a API não conseguiu, como o relaunch dos runs.
- **Cada disparo acontece uma vez por chave** (`routine_firing.dedupe_key`, único por Routine): o id do workflow do Schedule (que leva o horário), o `Idempotency-Key` do webhook ou o `eventId` do "Run now". O `eventId` da mensagem é um UUID v4 derivado da Routine e da chave: o v8 é dos eventos do sistema e `appendEvent` o recusa a uma pessoa (ADR-0040).
- **Falhas seguidas:** um disparo falha quando nada foi mandado (`refused`, com o motivo) ou quando o run que ele pediu terminou em `failed` ou `limit_reached`. Três falhas seguidas, contadas desde a última retomada, pausam a Routine como `failing`, e o Schedule com ela. "Run now" funciona com a Routine pausada.
- **Webhook:** `POST /hooks/routines/:token`, sem sessão, corpo até 64 KB, dos quais os primeiros 8 000 caracteres vão na mensagem; até 30 chamadas por minuto por Routine. O corpo vai para a Room, nunca para logs nem telemetria.

## Alternativas rejeitadas

- **Um workflow por Routine com `sleep` até o próximo horário:** exigiria um parser de cron com fuso no workflow e `continueAsNew`; o Schedule já faz isso e mostra os próximos horários.
- **Varredura por minuto no Run Worker com `next_run_at`:** pede uma biblioteca de cron nova e duplica o que o Temporal entrega.
- **Executar o run direto pelo `RunLauncher`, sem mensagem:** o run não teria `trigger_seq` nem o pedido visível na Room, e pularia os caps e a decisão de acesso da mensagem.

## Consequências

Mais fácil: o mesmo caminho de run serve para menção, Routine e webhook, e o histórico mostra o run de cada disparo. Mais difícil: a lista de Routines pergunta ao Temporal o próximo horário de cada uma (sem horário quando ele não responde), e a contagem de falhas lê os últimos disparos a cada listagem e disparo. Uma Routine continua em nome de quem criou mesmo quando o Owner a retoma.

## Como é conferido

`policy/can-manage-routine.unit.test.ts`; `routines/routines.int.test.ts` (disparo em nome de quem criou com a marca, idempotência, pausa, "Run now", três falhas seguidas e retomada, run que falhou, webhook com `Idempotency-Key` e token errado, dois workspaces, papéis, alvo indisponível, Routine apagada); `routines.routes.int.test.ts`; `routine-fire.wf.test.ts` (Schedule real do Temporal até a mensagem na Room, e pausa).

## Quando rever

Quando houver Triggers por evento (mensagem nova, Connection sincronizada) ou quando uma Routine precisar falar como o próprio agent, sem pessoa que pediu.
