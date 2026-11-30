# ADR-0119: "Always allow" é uma regra permanente de um agent para uma operação de uma Tool, aprovada pelo gate e só enquanto quem a criou ainda poderia aprovar; a recusa leva o motivo ao run; uma operação pode ser desligada

Status: proposta, emendada pelo ADR-0136 e pelo ADR-0168 (nível por agent e Tool; "Always allow" nunca aprova operação sensível) (launch pack, aprovado pelo fundador em 2026-11-13 para o lançamento)
Data: 2026-11-13
Origem: launch pack, fatia "aprovações mais ricas e nível de acesso por operação". Emenda o ADR-0069 (que pedia rever "Quando houver 'Always approve'") e o ADR-0064 (operações oferecidas ao run).

## Contexto

Hoje toda escrita de uma Tool pede aprovação na Room, um membro ativo decide (só o dono da conta, numa conta pessoal, ADR-0078), o pedido expira em 24 h e a ação aprovada roda uma vez, com as permissões conferidas de novo (ADR-0069). Para o lançamento, o fundador pediu: um cartão que mostre claramente o que vai acontecer; a recusa com um "por quê" que o agent leia e use; "Always allow" para não aprovar de novo a mesma ação do mesmo agent; e, por operação de uma Tool, os níveis Read, Needs approval e Off.

## Decisão

- **Regra permanente (`approval_rule`).** Aprovar com `alwaysAllow` (`room` ou `everywhere`) cria, na mesma transação da decisão, uma regra do agent do run para a mesma Tool e a mesma operação, nesta Room (`room_id`) ou em todas (`null`). Só cria quem poderia aprovar aquela escrita à mão (`canMakeApprovalRule`): membro ativo da Room, nunca um agent, nunca num pedido de conta (ADR-0078), nunca numa Room arquivada, e, numa Tool de conta pessoal, só o dono da conta. A regra só é revogada (`revoked_at`, `revoked_by`), nunca apagada (ADR-0024).
- **A regra aprova pelo mesmo caminho.** O pedido continua passando pelo gate (`requestApproval`, `checkBeforePost`, G5). Sob a trava da Room, depois do gate, procura a primeira regra ativa (a da Room, depois a de todas) cujo criador, com o papel e a participação na Room lidos agora, ainda passaria em `canMakeApprovalRule`. Achando, a linha `approval` nasce `approved`, com `decided_by` = criador da regra, `decided_at` = hora do pedido e `rule_id`; o `approval.requested` leva `rule: { ruleId, createdBy }`, e o log de auditoria ganha a entrada `approval.approved` em nome do criador. Depois do commit o run recebe `approvalDecided`, como numa decisão por pessoa; o varredor de decisões não ouvidas cobre a falha. O workflow do run não muda: estaciona e retoma como antes, e `executeAction` confere tudo de novo (versão das permissões, Tool valendo na Room, hash dos argumentos). Por isso a regra de uma conta pessoal só vale para os runs que o próprio dono pediu.
- **Sem "Allowed without approval" por operação.** Uma escrita liberada para todos os agents sem ninguém consentir contraria o ADR-0069 (toda escrita é consentida por uma pessoa). O que existe é a regra, de uma pessoa, para um agent. O nível fica fora.
- **Operação desligada.** `tool_operation.access` aceita `off`. `listRoomTools` não oferece ao run a operação desligada, e a releitura a cada chamada (ADR-0064) a recusa se for desligada no meio do run; uma aprovada e desligada antes de rodar termina `not_allowed`.
- **Motivo da recusa.** A decisão `decline` aceita `reason` (até 500 caracteres), gravado em `approval.decline_reason` e no payload do `approval.declined`. A retomada entrega ao modelo "<pessoa> declined this action… Their reason, in their words: <decline_reason>…</decline_reason>", rotulado como palavras de uma pessoa, não instrução do sistema. Em volta do motivo, o texto do sistema diz ao modelo que, se o motivo disser como mudar a ação, ele a peça de novo com a mudança, o que abre um novo pedido de aprovação na Room; se não puder seguir, que não peça de novo e diga por quê; e nunca a mesma ação sem mudança. Sem motivo, diz que não peça de novo naquela resposta (#1113). Com motivo, o runtime não depende de o modelo obedecer ao texto: exige primeiro a mesma Tool, mudada; só depois aceita o porquê de não poder, desde que não só repita a recusa; e barra a ação recusada sem mudança (ADR-0136). O motivo nunca vai a log nem a telemetria (ADR-0014).
- **Leitura e revogação.** `GET /approval-rules[?agentId]` mostra as regras de quem pergunta, e todas a um Owner (`canRevokeApprovalRule`); o nome da Room só a quem a lê. `DELETE /approval-rules/:ruleId` revoga; quem não pode recebe 404.

## Alternativas rejeitadas

- **Pular o pedido inteiro quando há regra:** a ação ficaria fora do gate e sem registro na Room; o pedido aprovado mantém o hash, a auditoria e o cartão.
- **A regra valendo pelo papel de quando foi criada:** quem saiu da Room ou do workspace continuaria aprovando.
- **Um evento novo `approval.auto_approved`:** dois eventos fora da mesma transação ou um tipo novo em toda a pilha; o campo `rule` no `approval.requested` é atômico.

## Consequências

- Migration `0077` (o integrador renumera): tabela `approval_rule`, colunas `approval.decline_reason` e `approval.rule_id`, `off` em `tool_operation_access_check`.
- Não coberto: um teste de workflow com a regra (o caminho é o de uma decisão rápida); a regra revogada entre o pedido e a execução ainda roda aquela ação; a lista em Manage → Governance (fica na página do agent).

## Como é conferido

- `packages/domain/src/modules/policy/can-make-approval-rule.unit.test.ts`; `packages/domain/src/modules/runs/approval-rules.int.test.ts` (motivo, regra aprovando com execução única, criador que saiu, revogação, dois workspaces, operação desligada); `apps/api/src/routes/room-approvals.routes.int.test.ts`; `apps/web/src/components/agora/approval-card.launch.test.tsx`.

## Em linguagem simples

Quem aprova uma ação pode marcar "Always allow": dali em diante, o mesmo agent faz aquela mesma ação naquela Tool sem perguntar, enquanto essa pessoa ainda puder aprovar ali. A Room vê uma linha dizendo de quem é a regra, e a regra pode ser revogada na página do agent. Quem recusa pode dizer por quê, e o agent lê isso para tentar de outro jeito. O Owner pode desligar uma operação de uma Tool, e nenhum agent a vê.
