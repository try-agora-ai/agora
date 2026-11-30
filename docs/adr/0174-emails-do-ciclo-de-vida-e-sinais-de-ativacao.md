# ADR-0174: Os e-mails do ciclo de vida saem aos Owners uma vez por tipo e Owner, e os sinais de primeiro valor e de "ativado" uma vez por workspace, por uma varredura do run-worker que conta só Runs pedidos por pessoas e respondidos

Status: proposta
Data: 2026-11-29
Origem: #1414, fatias 5 e 6 do discovery `~/brain/20-agora/agora/raw/2026-11-28-onboarding.md` (§4.6 e §4.7), com os critérios da revisão Codex de 2026-11-28 (`~/brain/20-agora/agora/raw/2026-11-28-revisao-codex-discoveries.md`). Segue o molde do [ADR-0160](0160-avisos-de-creditos-em-50-80-e-100-por-cento-do-pool.md) (varredura e "uma vez" por constraint) e usa o Trial do [ADR-0157](0157-trial-promocional-no-nascimento-do-workspace.md) e o primeiro uso do ADR-0121.

## Contexto

Quem cria um workspace pela web não recebe nenhum e-mail depois do login: nem boas-vindas, nem lembrete de pedir uma primeira tarefa ou de convidar alguém, nem aviso de que o Trial vai acabar (hoje só a página de Billing avisa). E o produto não tem definição de "ativado" nem medida do tempo até o primeiro valor, que o discovery quer abaixo de 10 minutos de mediana. A issue pede os dois, uma vez por workspace, sem conteúdo de Room, e os e-mails em inglês, como a interface (ADR-0015).

## Decisão

- **Quem entra.** Só os workspaces criados pela web, os que têm a linha de `workspace_onboarding` (ADR-0121) e nascem no Trial (ADR-0157), dos últimos 40 dias (os 30 do Trial, os 3 do último e-mail e folga). Os de amostra, de demo e os anteriores ao primeiro uso ficam de fora.
- **Run humano respondido.** É o que conta para tudo, inclusive o lembrete da primeira tarefa: Run `done` com `posted`, que não é nova tentativa ("Try again", `retry_of` vazio), cujo gatilho é um `message.posted` escrito por uma pessoa (`author_type = user`) e sem `payload.routine`. Ficam fora a Routine, o agent que chama outro, a saudação de um agent a quem entra (#1411, cujo gatilho é um evento da Room), e os Runs que falharam, pararam num limite ou foram cancelados. O módulo `runs` lê os Runs respondidos em páginas (`listAnsweredRuns`, por `created_at` e `id`); o módulo `rooms` diz quais gatilhos são de pessoas (`findTriggersByPeople`). O filtro vem antes de qualquer corte: a varredura lê páginas até passar dos 7 dias com uma primeira resposta encontrada, ou até os Runs acabarem, para que Runs de Routine não escondam o de uma pessoa.
- **Os e-mails e as janelas.** Aos Owners (`canSetUpWorkspace`), cada um com uma janela contada da criação do workspace ou do fim do ciclo do Trial (`workspace_plan.cycle_ends_at`), para que uma varredura atrasada (um deploy, um worker parado) não mande boas-vindas dias depois:

  | Tipo | Quando |
  | --- | --- |
  | `welcome` | nas primeiras 24 h |
  | `first_task_nudge` | de 24 h a 3 dias, sem nenhum Run humano respondido |
  | `invite_nudge` | de 3 a 7 dias, com uma só pessoa ativa no workspace (membro removido e convite ainda não aceito não contam) |
  | `trial_ending_5_days` | de 5 dias a 1 dia antes do fim do Trial |
  | `trial_ending_1_day` | no último dia |
  | `trial_ended` | até 3 dias depois do fim |

  Os três do Trial só com o plano ainda `trial` e o estado `trial`: quem assinou não recebe. A issue decidiu 5 e 1 dia antes (o discovery sugeria 7 e 1). O e-mail de "convite aceito" a quem convidou, do discovery, fica fora desta decisão.
- **Uma vez por tipo e Owner.** Tabela `lifecycle_email` (`workspace_id`, `user_id`, `kind`, `outcome`, `created_at`), com índice único `(workspace_id, kind, user_id)` e chave estrangeira composta para `workspace_member`. A varredura grava a linha com `ON CONFLICT DO NOTHING` antes de mandar, e só quem gravou manda: duas varreduras ao mesmo tempo mandam um e-mail. Um Owner que entra dentro da janela recebe o seu; os outros não recebem de novo. Cada reserva é feita numa transação que segura a linha do workspace `FOR SHARE` (`holdActiveRole`, ordem de travas do ADR-0026), confere ali que a pessoa é Owner ativo e só então grava: uma remoção ou troca de papel, que pega essa linha antes, ou terminou (e a reserva é recusada) ou espera a reserva ser gravada.
- **Sem nova tentativa.** A linha guarda o desfecho: `sent`, `not_sent` (sem `RESEND_API_KEY`: o `Mailer` que só registra, como no ADR-0160) ou `failed` (o provedor recusou). Nenhum dos dois últimos volta a ser tentado: um e-mail de ciclo de vida atrasado perde o sentido, e reenviar arriscaria duplicar o que o provedor aceitou sem confirmar.
- **Texto.** Em inglês, com o nome do workspace e a data do fim do Trial; sem link (o run-worker não conhece a origem da web, como no ADR-0160): o texto aponta General, People e Manage → Billing. Nunca conteúdo de Room.
- **Primeiro valor.** A primeira resposta a um Run humano, com os segundos desde a criação do workspace (da criação ao fim do Run). Marcado uma vez em `workspace_onboarding.first_value_at`, por `UPDATE … WHERE first_value_at IS NULL RETURNING`.
- **Ativado.** Nos 7 primeiros dias contados da criação (pelo instante do pedido), 5 ou mais Runs humanos respondidos, pedidos em 2 ou mais dias UTC distintos, e uma destas: uma segunda pessoa que pediu um desses Runs, ou uma fonte utilizável. Fonte utilizável é uma Tool ativa com ao menos uma operação ativa e ligada (`access` diferente de `off`, `hasUsableTool`), ou uma Connection de conhecimento ativa com data source no Core e sem recarga pendente (`hasUsableKnowledgeConnection`). A regra é pura (`isActivated`), lida até o oitavo dia (um dia para o Run pedido no sétimo terminar) e marcada uma vez em `workspace_onboarding.activated_at`. A fonte só conta se existia dentro dos 7 dias: a primeira varredura que a vê nesse prazo, mesmo antes de qualquer Run respondido, marca `workspace_onboarding.source_seen_at`, e no oitavo dia vale a marca, não o estado de então. Uma fonte ligada no oitavo dia não ativa, nem quando a varredura começou no sétimo e só a leu depois (a marca leva a hora da leitura); uma que já existia no sétimo continua valendo para o quinto Run pedido nele e respondido na folga.
- **Quando.** De minuto em minuto no run-worker (`sweepOnboarding`), como os avisos de crédito; a primeira 30 s depois da partida.
- **Observabilidade.** Cada contagem sai assim que a sua linha ou marca é gravada (um `OnboardingRecorder` que o run-worker passa à varredura), e não no fim dela: um workspace que falha depois não leva as contagens dos anteriores, que as marcas já impedem de achar de novo. `agora.onboarding.lifecycle_email.count` por tipo e desfecho; `agora.onboarding.first_value` (histograma, segundos); `agora.onboarding.activated`. As linhas `lifecycle email` (ids do workspace e do Owner, tipo, desfecho), `onboarding first value` (id e segundos) e `onboarding activated` (id), e o `email sent` por tipo, que já existia. Sem nome, endereço ou texto (ADR-0014).

## Alternativas rejeitadas

- **Mandar as boas-vindas na criação do workspace, pela API:** é o mais imediato, mas a API não tem varredura para os outros e-mails, e dois caminhos para o mesmo registro de envio se separam. Um minuto de atraso não muda nada para quem lê um e-mail.
- **"Uma vez" por workspace e tipo:** o segundo Owner nunca receberia, e um envio parcial (um Owner aceito, outro recusado) não teria como ser registrado por destinatário.
- **Reenviar o que falhou:** cada e-mail tem uma janela curta; o que chega tarde confunde, e o provedor pode ter aceitado sem a confirmação chegar.
- **Contar qualquer Run com `requested_by`:** a Routine e a nova tentativa carregam a pessoa que as criou ou clicou, e inflariam o primeiro valor e a ativação sem uma pessoa pedir nada naquele momento.
- **Guardar os sinais só na telemetria:** sem a marca no banco, um worker reiniciado ou duas réplicas emitiriam o sinal de novo.
- **Fonte por existir uma Connection ou Tool, como no checklist:** uma Tool com tudo desligado, ou uma Connection que ainda não chegou ao Core, não dá nada ao agent.

## Consequências

- O run-worker precisa de `RESEND_API_KEY` e `RESEND_FROM` (os mesmos do ADR-0160) para os e-mails saírem; sem eles, cada e-mail fica registrado como `not_sent` e não sai mais tarde.
- Cada workspace criado pela web nos últimos 40 dias é lido uma vez por minuto (algumas contagens e, enquanto o primeiro valor ou o "ativado" estão em aberto, os Runs respondidos em páginas de 200). Com muitos workspaces novos, a janela ou o período mudam.
- Que o conteúdo da Connection já foi indexado no Core não é verificado: é outro serviço.
- A marca da fonte leva a hora em que a fonte foi lida, não a do início da varredura. Outro caso de borda de segundos na janela de 7 dias é risco aceito, por decisão do orquestrador em 2026-11-29: é uma métrica de ativação, não uma regra de segurança.
- Reabre esta decisão: o e-mail de convite aceito, link de volta à web nos e-mails, e-mails no idioma de quem criou, ou uma revisão da definição de "ativado" com os primeiros 30 workspaces (discovery, §4.7).

## Como é conferido

`packages/domain/src/modules/onboarding/activation.unit.test.ts` (a regra de ativação e o primeiro valor), `packages/domain/src/modules/onboarding/onboarding-sweep.int.test.ts` (cada e-mail uma vez com a varredura duas vezes e três ao mesmo tempo, dois workspaces, Owner que entra depois, janelas e varredura atrasada, Trial terminando e terminado e quem assinou, sem provedor, recusa do provedor, Routine e nova tentativa fora, sinais uma vez e sem nome, e-mail ou texto, Tool desligada, Runs de Routine em várias páginas, contagem por ocorrência, fonte ligada no oitavo dia, fonte do sétimo dia com resposta na folga, membro removido, Owner removido durante o envio e durante a reserva), `packages/telemetry/src/onboarding-metrics.unit.test.ts` e `packages/domain/src/platform/db/migrate.int.test.ts`.
