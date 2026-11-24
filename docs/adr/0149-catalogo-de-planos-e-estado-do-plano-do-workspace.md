# ADR-0149: Os planos ficam num catálogo em código, o plano de cada workspace numa linha com histórico só-acrescenta, e o ciclo concede créditos pelo razão, uma vez

Status: proposta
Data: 2026-11-24
Origem: #1325, fatia 5 do épico #1317 (cobrança por créditos). Discovery em `~/brain/20-agora/agora/raw/2026-11-24-discovery-billing-mercado.md`, §C.3 e fatia 12; decisões do fundador no épico. Usa o razão (ADR-0146) e o retrato de armazenamento (ADR-0147).

## Contexto

O fundador decidiu os planos (Trial, Starter, Growth, Scale, Enterprise) e que no lançamento só há limite duro de créditos e de armazenamento (arquivos guardados e conhecimento indexado); agents, Connections, Routines e calls ficam livres. Não existia a noção de plano: todo workspace era igual. As fatias seguintes (débito, limites no upload e na indexação, Stripe, telas) precisam de um lugar só para os números de cada plano, do plano em que o workspace está e de decisões do `policy` que os leiam.

## Decisão

- **Catálogo em código.** `packages/domain/src/modules/billing/plan-catalog.ts` (`PLAN_CATALOG`) é o único lugar dos números de cada plano: preço mensal (centavos de US$), créditos do ciclo e o tipo da concessão (`promotional` no Trial, `plan_monthly` nos pagos), fim do ciclo (30 dias no Trial; um mês de calendário nos outros, no último dia do mês quando o dia não existe), preço do crédito extra (micro-US$), limite de arquivos guardados (bytes), limite de conhecimento indexado (trechos), modelos permitidos e o estado com que o plano começa. Os números são os de partida do épico e mudam só ali. Um teste de unidade procura os números do catálogo no código de `apps/` e `packages/` e falha se achar um fora dele: os grandes (créditos, centavos, bytes, trechos), com ou sem `_` e em notação científica (`1e9`), em linhas que falam de plano, crédito, preço, limite ou armazenamento; os pequenos que alguém digitaria (o preço em dólares, os GB), só em linhas que nomeiam um plano e uma medida, porque esses números estão em toda parte.
- **Números de partida.** Trial: 2.000 créditos promocionais, 30 dias, 1 GB e 10 mil trechos, só `gpt-6-luna`, `claude-haiku-5-5` e `deepseek-flash` (os mais baratos da tabela de preços, ADR-0145). Starter: US$ 100, 10 mil créditos, 10 GB e 100 mil trechos. Growth: US$ 350, 40 mil, 50 GB e 500 mil. Scale: US$ 1.000, 125 mil, 200 GB e 2 milhões. O crédito extra sai pelo preço do crédito do próprio plano (US$ 0,01, 0,00875 e 0,008). Enterprise: tudo por contrato; o operador concede por `ops:credits` e nenhum limite vale até um contrato dizer qual.
- **Plano interno.** `internal` é o plano de quem não tem linha: sem limite, todo modelo, nenhum crédito concedido. É como todo workspace se comportava antes; os workspaces existentes ficam nele sem migração de dados, até o operador definir outro.
- **Estado do plano.** `workspace_plan`, uma linha por workspace no banco da API: plano, estado (`trial`, `active`, `past_due`, `held`, `canceled`), início e fim do ciclo. Nesta fatia o operador só leva a `trial` ou `active`; os outros estados existem para a Stripe (inadimplência, retenção, cancelamento) e ainda não mudam nenhuma decisão.
- **Histórico imutável.** Cada mudança grava uma linha em `workspace_plan_change` (plano anterior, plano, estado, ciclo, `changed_by` e quando). Um trigger recusa `UPDATE` e `DELETE`, como no razão. `changed_by` é `operator:<apelido>` (nunca e-mail) e, depois, o provedor de pagamento.
- **Troca sob trava.** `setWorkspacePlan` segura a linha do workspace e insere a linha do plano ou a trava (`FOR UPDATE`) na mesma transação: duas trocas ao mesmo tempo se enfileiram, e o mesmo plano mandado duas vezes muda uma. Um plano novo, ou o mesmo depois do fim do ciclo, começa um ciclo agora; o mesmo plano dentro do ciclo não muda nada.
- **Concessão do ciclo pelo razão, uma vez.** Depois do commit da troca, a concessão do ciclo passa por `grantCredits` (ADR-0146), com validade no fim do ciclo e chave `plan_cycle:<plano>:<início do ciclo>`. Repetir o comando não concede de novo: uma concessão do ciclo que já existe é reconhecida pela chave antes de qualquer conferência, sem recalcular o valor pelo catálogo de hoje nem o teto do saldo. Se a concessão falhar depois da troca, repetir o comando a concede, pelo catálogo do momento. Quem dispara é o operador agora (`ops:plan set`) e a Stripe depois, pela mesma operação.
- **Decisões no `policy`.** `canUseModel`, `canStoreFile` e `canIndexKnowledge` são funções puras sobre `PlanFacts`: os limites do plano e o que o último retrato de armazenamento mediu (arquivos da Library mais anexos, em bytes; trechos do Core). Chegar ao limite pode, passar não; um workspace que o retrato já mediu acima dele não guarda mais nada. Os fatos são lidos a cada decisão (`findPlanFacts`), sem cache: a troca de plano vale na hora. Nenhum outro limite duro entra.
- **Operador.** `bun run ops:plan set <workspace_…> <plano> --by <apelido>` e `show <workspace_…>`, no molde do `ops:credits`.
- **Observabilidade.** A troca escreve `workspace plan changed` com o workspace, o plano anterior, o novo e o estado; sem o operador nem nomes. A concessão do ciclo conta no `agora.credit.entry.count`, como as do `ops:credits`.

## Alternativas rejeitadas

- **Catálogo no banco, editável pelo operador:** muda sem deploy, mas perde a revisão no pull request e o teste que prende os números num lugar. Fica para quando os preços mudarem com frequência (como no ADR-0145).
- **Só o histórico, com o estado atual lido da última mudança:** a trava e a leitura de cada decisão ficariam numa consulta ordenada em vez de uma linha por workspace.
- **Backfill de todos os workspaces para um plano:** mudaria o staging e a produção sem decisão do operador; a ausência de linha já diz "como hoje".
- **Conceder o ciclo na mesma transação da troca:** juntaria duas travas (plano e saldo) num caminho que não precisa delas juntas; a chave do ciclo já torna a concessão segura de repetir.
- **Limites duros também em agents, Connections, Routines e calls:** o fundador decidiu deixá-los livres no lançamento.

## Consequências

- A troca e a concessão são duas transações: entre elas, o workspace pode estar no plano novo sem os créditos do ciclo, até o comando terminar ou ser repetido.
- Os limites de armazenamento leem o retrato do dia, com até um dia de atraso (ADR-0147). A aplicação no upload e na indexação é outra fatia.
- Duas trocas no mesmo milissegundo ordenam o histórico pelo id, não pela ordem em que travaram.
- Trocar e destrocar de plano no mesmo ciclo concede cada vez um ciclo novo: é o operador que decide; a Stripe trará o rateio.
- Reabre esta decisão: preços que mudem com frequência, limite por assento ou por recurso, rateio de troca no meio do ciclo, ou um Enterprise com limites próprios por contrato.

## Como é conferido

`packages/domain/src/modules/billing/plan-catalog.unit.test.ts` (números de cada plano, modelos do Trial, ciclo e a busca dos números fora do catálogo), `packages/domain/src/modules/policy/can-use-plan.unit.test.ts`, `packages/domain/src/modules/billing/workspace-plan.int.test.ts` (concessão uma vez, corrida, troca que vale na hora, sem plano, dois workspaces, retrato, ciclo seguinte, trigger), `apps/api/src/plan-command.int.test.ts` e `packages/domain/src/platform/db/migrate.int.test.ts`.
