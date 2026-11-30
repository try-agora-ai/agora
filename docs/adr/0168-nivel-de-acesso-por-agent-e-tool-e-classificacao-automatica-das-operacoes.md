# ADR-0168: Nível de acesso por agent e Tool, com a classificação automática das operações só sugerindo

Status: proposta (#1406); emenda o [ADR-0119](0119-regra-sempre-permitir-motivo-da-recusa-e-operacao-desligada.md) e o [ADR-0069](0069-escrita-pede-aprovacao-na-room-o-run-espera-o-sinal-e-a-acao-roda-uma-vez.md)
Data: 2026-11-28
Origem: decisões do fundador de 2026-11-28 (modo rápido) e a revisão Codex dos discoveries do mesmo dia, com a decisão do orquestrador sobre o conflito entre as duas.

## Contexto

Até aqui toda operação de uma Tool nascia "Needs approval", o Owner marcava as leituras à mão e toda escrita pedia a aprovação de uma pessoa, salvo uma regra "Always allow" (ADR-0119). O ADR-0119 recusou um "Allowed without approval" por operação porque uma escrita liberada para todos os agents sem ninguém consentir contrariava o ADR-0069. O fundador pediu o modelo do agentes.chat: o Owner escolhe, por agent e Tool, "Read only", "Read and write" ou "Ask for approval"; as operações são classificadas sozinhas (anotações do servidor, verbo do nome, um modelo barato nos ambíguos); uma Tool conectada vale para todos os agents. A revisão Codex pediu que a permissão de escrever sem perguntar venha de um consentimento verificável, nunca da classificação.

## Decisão

- **O nível é o consentimento.** `agent_tool_access` guarda, por agent e Tool, `read_only`, `read_write` ou `ask`, e quem o escolheu (`granted_by`, um Owner). Só o Owner o muda (`setAgentToolAccess`, `canManageTools`), numa Tool que a versão atual do agent tem. "Read only" não oferece ao run nenhuma escrita (`canOfferToolOperation`); "Read and write" deixa uma escrita comum rodar sem perguntar; "Ask for approval" pergunta toda escrita. Uma Tool que a versão escolheu sem linha de nível fica em `ask`: as Tools que já existiam mantêm o comportamento de antes, sem migração de dados.
- **A Tool nova é de todos os agents ativos.** Na transação que cria a Tool (por chave ou por OAuth), cada agent ativo do workspace ganha uma versão nova, igual à atual mais a Tool, salva pelo Owner que conectou (`giveToolToActiveAgents`), e uma linha `read_write` em nome dele. A versão continua dizendo que Tools um run tinha (#384), e o Owner tira a Tool de um agent pelo editor, como antes.
- **A escrita continua fora do laço.** Uma escrita que roda sem perguntar passa pelo mesmo caminho do ADR-0119: `requestApproval`, sob a trava da Room e depois do gate, confere `canRunWithoutApproval` (nível `read_write`, operação `write`, Tool de conta compartilhada) e que quem escolheu o nível ainda é Owner; o pedido nasce `approved`, com `decided_by` = esse Owner, `approval.by_level` e `byLevel: { grantedBy }` no `approval.requested`. O run retoma como numa decisão por pessoa, e `executeAction` confere tudo de novo e chama a Tool uma vez. A linha da aprovação e a entrada de auditoria nascem na mesma transação, e a repetição do pedido acha a que escreveu.
- **Auditoria.** Cada escrita sem aprovação grava `approval.auto_approved` no log de auditoria, em nome de quem escolheu o nível, e a página da Tool lista as últimas 50 para o Owner (`GET /library/tools/:toolId/unapproved-writes`): agent, operação, estado e quando; nunca os argumentos.
- **Sensível pergunta sempre.** `tool_operation.access` ganha `sensitive`. Nenhum nível a deixa rodar sem uma pessoa, e uma regra "Always allow" nunca a aprova: não é criada para uma operação sensível (`canMakeApprovalRule`, `cannot_make_approval_rule`) e a que existia deixa de aprovar quando o Owner marca a operação sensível.
- **A classificação só sugere e nunca amplia sozinha.** Ao ler a lista, cada operação nova é classificada por `classifyOperation`: um verbo sensível em qualquer parte do nome (apagar, remover, enviar, pagar, cobrar, reembolsar, transferir, cancelar, revogar, publicar, merge, deploy, release, rollback…) a faz sensível; "Read" pede o `readOnlyHint` do servidor e um verbo de leitura concordando, então um hint falso nunca transforma uma escrita em leitura executável; um verbo de leitura que o servidor não confirma, ou um verbo de escrita, é escrita. Sem verbo conhecido, a operação nasce `sensitive` com `classified_by = 'judge_pending'`. `destructiveHint` não decide nada, porque o MCP o assume verdadeiro quando o servidor não diz. A operação que já existia guarda a classificação, e a correção do Owner (`classified_by = 'owner'`) nunca é sobrescrita.
- **O juiz só escolhe entre escrita e sensível.** No Run Worker, uma varredura a cada 30 s lê até 50 operações pendentes de todos os workspaces e pede ao modelo barato (`TOOL_OPERATION_JUDGE_MODEL`, GPT-6 Luna por padrão, porta `ToolOperationJudge`) `write` ou `sensitive`; na dúvida, sensível. A resposta fica 30 dias no Valkey pela hash do nome e da descrição, para todos os workspaces. A API não tem chave de modelo, por isso o juiz não roda na listagem.
- **Créditos do juiz (ADR-0154).** Cada chamada grava um evento de uso `tool_judge` no workspace da operação e o débito pela mesma regra; um workspace sem crédito, com `BILLING_ENFORCEMENT` ligado, não é julgado, e cada workspace tem no máximo 5 chamadas por passada. O cache não custa nada.
- **Conta pessoal.** Uma escrita com a conta pessoal de quem pediu continua pedindo o ok do dono da conta (ADR-0078), em qualquer nível, até o fundador decidir outra coisa.
- **Off continua acima de tudo.** Uma operação `off` não é oferecida nem roda, em nenhum nível.
- **Observabilidade.** `agora.tool.write.count` por `approved_by` (`person`, `rule`, `level`) e o fim de cada ação em `agora.action.count`; `agora.tool.operation.classified` por origem; o log `approval requested` leva `byLevel`. Nunca o workspace, a Tool, a operação ou um argumento na telemetria.

## Alternativas rejeitadas

- **A linha de nível dando a Tool ao agent, sem versão nova:** o Owner não teria como tirar a Tool de um agent e a versão deixaria de dizer que Tools um run tinha.
- **Confiar no `readOnlyHint` ou no juiz para "Read":** a classificação ampliaria sozinha o que roda sem ninguém consentir.
- **Rodar a escrita de "Read and write" dentro do laço do agent:** perderia a execução única, a releitura das permissões e o cartão na Room.
- **Juiz na listagem, na API:** a API não tem chave de modelo e a listagem esperaria o modelo.

## Consequências e riscos

- Migration `0121` (quem fizer merge depois regenera): `agent_tool_access`, `tool_operation.classified_by` com `sensitive` no check, `approval.by_level`, `approval.auto_approved` no log de auditoria e `tool_judge` no evento de uso.
- Um agent criado depois da Tool não a recebe: escolhe no editor, e fica em `ask` até o Owner mudar.
- A linha de nível de uma Tool que o editor tirou do agent fica; se o editor devolver a Tool, o nível antigo volta.
- Servidores sem anotações têm as leituras classificadas como escrita: rodam pelo caminho da aprovação (sem perguntar em "Read and write") até o Owner marcá-las "Read".

## Como é conferido

- `packages/domain/src/modules/library/classify-operation.unit.test.ts`, `packages/domain/src/modules/policy/can-run-tool-operation.unit.test.ts`, `packages/domain/src/modules/policy/can-make-approval-rule.unit.test.ts`.
- `packages/domain/src/modules/runs/tool-access-levels.int.test.ts` (os três níveis, sensível, auditoria, Owner rebaixado, "Always allow" e sensível, dois workspaces) e `packages/domain/src/modules/runs/classify-pending-operations.int.test.ts` (juiz, cache, créditos, teto, correção do Owner).
- `apps/api/src/routes/tool-access.routes.int.test.ts`; `packages/telemetry/src/tool-access-metrics.unit.test.ts`; `apps/web/src/components/agora/tool-access-levels.test.tsx`.

## Em linguagem simples

Cada agent tem, em cada Tool, um de três níveis que o Owner escolhe: só ler, ler e escrever, ou pedir aprovação para toda escrita. Uma Tool nova já vale para todos os agents em "ler e escrever", e o Owner aperta onde quiser. O Ágora adivinha sozinho o que cada operação faz, mas essa adivinhação nunca libera nada por conta própria: o que parece perigoso (apagar, enviar, pagar, publicar…) sempre pede o ok de uma pessoa, e o que ele não sabe dizer também pede, até um modelo barato ou o Owner decidir. Toda escrita que rodou sem perguntar aparece na página da Tool.
