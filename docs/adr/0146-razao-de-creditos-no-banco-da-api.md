# ADR-0146: O saldo de créditos é um razão só-acrescenta no banco da API, com a projeção travada por workspace; o provedor de pagamento só cobra

Status: proposta; emendada pelo [ADR-0151](0151-debito-admissao-e-parada-por-falta-de-creditos.md) (o débito do uso deixa o saldo abaixo de zero por no máximo uma chamada; a admissão do Run reserva créditos); emenda do #1383, como proposta (a varredura roda logo depois de cada partida)
Data: 2026-11-24
Origem: #1318, fatia 2 do épico #1317 (cobrança por créditos). Discovery em `~/brain/20-agora/agora/raw/2026-11-24-discovery-billing.md`, §3, §5 e fatias 0 e 4 da §9; decisões do fundador no épico.

## Contexto

O Ágora vai cobrar por créditos da empresa, sem assento. O fundador decidiu que o saldo mora no nosso banco e que a Stripe só cobra (assinatura, checkout, pacotes, recarga, portal, impostos). O débito do Run precisa da mesma transação e da mesma trava que admitem o Run (ADR-0066), então o razão não pode morar num serviço à parte, com saga e HTTP no caminho de cada mensagem. Não havia módulo de cobrança, ADR nem os termos no glossário.

## Decisão

- **Unidade.** 1 crédito = US$ 0,01 no preço do Starter; o débito de um uso é o custo real × multiplicador, convertido em créditos. O multiplicador (3 na partida) e os números dos planos ficam em configuração, não neste ADR. Dentro do sistema o valor é sempre **milicrédito inteiro** (1 crédito = 1.000), em `bigint`, sem ponto flutuante, como o micro-dólar do ADR-0036. **Arredondamento:** cada uso é convertido para cima, ao milicrédito inteiro, uma vez, no evento de uso (fatias seguintes); a soma de usos nunca é arredondada de novo. O comando do operador recusa valores mais finos que um milicrédito. A tela mostra créditos com uma casa decimal. **Teto:** um movimento vai até 10¹² milicréditos (um bilhão de créditos) e o saldo de um workspace até 10¹⁵; acima disso a concessão é recusada (`balance_limit_reached`). Abaixo de 2⁵³, toda soma da projeção em `number` é exata.
- **Módulo `billing`, no banco da API** (`packages/domain/src/modules/billing`), com três tabelas:
  - `credit_grant`: cada entrada de créditos, com `kind` (`plan_monthly`, `promotional`, `top_up`, `operator_adjustment`), valor, `expires_at` (nulo: não vence), `priority`, `source` (id do provedor ou `operator`), `granted_by` e chave de idempotência única por workspace.
  - `credit_entry`: o razão. Cada movimento grava uma linha por concessão tocada, com valor com sinal e `kind` (`grant`, `reserve`, `release`, `debit`, `refund`, `expire`, `adjust`), a chave do movimento, o autor (`actor`) e o motivo. O resto de uma concessão é a soma das linhas dela.
  - `credit_balance`: a projeção, uma linha por workspace, com `available_millicredits` (soma de todas as linhas) e `reserved_millicredits` (o que as reservas abertas seguram, já fora do disponível).
- **Só acrescenta.** Um trigger recusa `UPDATE` e `DELETE` em `credit_grant` e `credit_entry`, como no `room_event` e no `audit_entry`. Correção é outra linha (`refund`, `adjust`). Só a projeção é atualizada.
- **Mesma transação, uma trava.** Todo movimento segura a linha do workspace (`FOR SHARE`), trava a linha de `credit_balance` (`SELECT … FOR UPDATE`, criada no primeiro uso), grava as linhas do razão e a projeção, e só então faz commit. A idempotência é lida sob a trava e garantida pelo índice único `(workspace_id, kind, idempotency_key, grant_id)`: o mesmo débito enviado duas vezes debita uma, e a mesma chave com outro valor, ou com o sinal trocado num ajuste, é recusada (`idempotency_key_reused`).
- **Ordem das travas: Room, depois saldo.** Quem precisar das duas (a admissão do Run, na fatia de débito) trava a Room primeiro (ADR-0010, ADR-0066) e o saldo depois. Nenhum caminho trava o saldo e depois a Room, o que exclui o deadlock entre as duas.
- **Ordem de consumo.** Primeiro a concessão que vence antes (sem validade por último); entre as que vencem juntas, a de menor prioridade: promocional (10), plano (20), recarga (30), ajuste do operador (40); depois a mais antiga. A prioridade é gravada na concessão a partir do `kind`.
- **Vencimento.** A varredura do run-worker, a cada hora, grava `expire` com o resto de cada concessão vencida. Todo movimento também vence, na própria transação e antes de consumir, as concessões do workspace que já passaram da validade: o crédito vencido nunca é gasto, mesmo antes da varredura. Crédito que volta (liberação ou estorno) para uma concessão já vencida vence junto.
- **Reserva e acerto.** `reserve` tira do disponível e soma ao reservado; `release` devolve, pela chave da reserva, uma vez; `debit` consome pelo uso real, idempotente pela chave da chamada; `refund` devolve um débito inteiro, uma vez. A fatia de débito compõe isso como no discovery (§3.3): reserva pequena na admissão, checagem antes de cada chamada, débito pelo custo real depois dela e liberação do resto no fim do Run.
- **Saldo esgotado.** Nesta fatia, reserva, débito e ajuste negativo são recusados (`insufficient_credits`) quando o disponível não cobre, e um `check` no banco impede o disponível negativo. A decisão do fundador (o Run termina a chamada em curso e para sem postar) pede que a última chamada possa deixar o saldo negativo em no máximo o custo dela; a fatia de débito traz essa regra junto com a mudança do `check`, num ADR que emenda este.
- **Checagem diária.** Uma vez por dia (UTC), na primeira varredura do dia, o run-worker soma o razão de cada workspace que tem projeção ou lançamento (a projeção apagada também conta como divergência) num snapshot e compara com a projeção. Divergência vira a linha de log `credit balance diverged`, com ids e valores, fonte do alerta.
- **Operador.** `bun run ops:credits grant|adjust|list <workspace_…>`, no molde do `ops:feature` (ADR-0132). O comando exige `--by <apelido>` (letras, números, `.`, `_`, `-`; nunca e-mail), gravado como `operator:<apelido>` em `granted_by` e `actor`. O ajuste exige motivo. Diferente do ADR-0132, aqui quem moveu fica no dado: é dinheiro, e a auditoria pede o autor.
- **Permissões.** `canSeeBilling` e `canManageBilling` no `policy`: só o Owner, por enquanto (a Decisão 7 do épico, sobre o Manager, segue aberta). A #1378 fechou a Decisão 7: `canSeeBilling` inclui o Manager, `canManageAgentCaps` (Owner e Manager) define os tetos de agent, e `canManageBilling` fica só com o Owner, para pagamento e dinheiro (ADR-0153). Quem não pode ver recebe 404 quando as rotas nascerem.
- **Provedor de pagamento atrás de uma porta.** A Stripe (e o Metronome, se vier um Enterprise) só cria concessões por webhook e cobra; nada no domínio importa o SDK. A porta `PaymentProvider` nasce na fatia da Stripe, com a concessão `plan_monthly` idempotente pelo id da fatura.
- **Observabilidade.** Cada movimento devolve quantos lançamentos gravou por `kind`, e quem o chamou registra o contador `agora.credit.entry.count` por `agora.credit.entry.kind`, sem workspace nem valor (hoje o comando do operador e a varredura; o débito do Run, na fatia dele). A linha de log `credit entries recorded` leva também o workspace e o valor. Nada de conteúdo de mensagem (ADR-0014).

## Emenda (#1383), como proposta: a varredura roda logo depois de cada partida

Data: 2026-11-25. Achado da prova da Stripe (#1379, observação 1).

- **O defeito.** As varreduras periódicas do run-worker disparavam pela primeira vez só depois de um intervalo inteiro. A varredura horária desta decisão (vencimento das concessões, retenção do plano depois da carência do ADR-0152 e checagem diária) era adiada a cada reinício; com mais de um deploy por hora, podia nunca rodar.
- **A decisão.** As varreduras de billing rodam 30 s depois da partida e, daí em diante, no seu intervalo: a horária e as de cada minuto (recarga automática do ADR-0161, avisos do ADR-0160, pausa por gasto rápido do ADR-0165). O agendador (`apps/run-worker/src/every.ts`) continua rodando uma de cada vez, e uma execução que falha vira a linha de erro de sempre (`credit sweep failed`, por exemplo) sem impedir a próxima.
- **Repetir não dobra nada.** Um reinício dentro da hora roda a varredura de novo. Cada passo já é seguro de repetir: a concessão vencida não tem resto a vencer, o plano retido não está mais em `past_due`, e a checagem só lê. A checagem do dia fica na memória do processo, então um reinício a refaz; ela só lê e registra divergência, e isso é aceito.
- **Rejeitado: guardar no banco quando cada varredura rodou.** Pediria tabela nova e não muda o resultado, porque todos os passos são seguros de repetir; o atraso curto na partida basta.
- **Observabilidade.** Cada execução de uma varredura de billing que não falhou escreve uma linha, também quando não achou nada a fazer, só com contagens e a duração: `credit sweep ran` (workspaces vencidos, planos retidos, saldos checados), `automatic top-up sweep ran`, `credit warning sweep ran` e `spend velocity sweep ran`. A ausência dela mostra uma varredura que não roda.
- **Conferido por** `apps/run-worker/src/every.unit.test.ts` (relógio falso: primeira execução no atraso curto, reinícios mais frequentes que o intervalo, falha que não para a próxima, uma linha por execução com as contagens) e `apps/run-worker/src/credit-sweep.int.test.ts` (duas execuções seguidas não vencem, retêm nem checam em dobro).

## Alternativas rejeitadas

- **Saldo na Stripe (Meters e credit grants) ou no Metronome:** o saldo que para o Run estaria a uma chamada de rede de cada mensagem, sem a nossa transação; o estorno da Stripe é fraco e o Metronome é um segundo fornecedor no caminho crítico. Ficam para cobrar, não para guardar o saldo.
- **Serviço de cobrança com banco próprio:** o débito pediria saga e HTTP dentro da admissão (ADR-0004 continua valendo: só a API e o run-worker tocam essas tabelas, pelo domínio).
- **Coluna de resto em `credit_grant`, atualizada a cada débito:** tornaria a concessão mutável. O resto é a soma das linhas; se pesar, vira projeção à parte, como o saldo.
- **Ponto flutuante ou `numeric` com casas decimais:** o arredondamento ficaria implícito em cada soma.
- **Consumir pela prioridade antes da validade:** perderia crédito do cliente que vence antes, contra a regra de mercado (Stripe, Lovable).

## Consequências

- Cada movimento é uma transação curta com uma trava por workspace; dois débitos do mesmo workspace se enfileiram nela. Medir na fatia de débito, que põe um insert por chamada ao modelo no caminho do Run.
- O consumo lê o resto das concessões do workspace pela soma das linhas. Com muitas linhas, o índice `(workspace_id, grant_id)` segura; uma projeção por concessão é o próximo passo se pesar.
- Reabre esta decisão: um contrato Enterprise com compromisso e rampa, saldo compartilhado entre workspaces, ou o volume de lançamentos pedir outro armazenamento.

## Como é conferido

`packages/domain/src/modules/billing/credit-ledger.int.test.ts` (três concessões, débito idempotente, corrida com Postgres real, vencimento, cenário longo com a projeção igual ao razão, dois workspaces, trigger), `packages/domain/src/modules/policy/can-see-billing.unit.test.ts`, `apps/api/src/credits-command.int.test.ts` e `packages/domain/src/platform/db/migrate.int.test.ts`.
