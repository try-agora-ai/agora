# ADR-0172: O primeiro acesso é uma página inteira de cinco passos derivados dos dados, que termina no plano, e a volta do checkout vai a um destino do servidor, ligado ao workspace e à pessoa

Status: proposta
Data: 2026-11-30
Origem: #1412, fatias 3, 7 e 8 do discovery `~/brain/20-agora/agora/raw/2026-11-28-onboarding.md`, adaptadas às decisões do fundador de 2026-11-28 (Trial sem cartão, pagamento todo dentro da plataforma), e os critérios da revisão Codex de 2026-11-28 (`~/brain/20-agora/agora/raw/2026-11-28-revisao-codex-discoveries.md`, item 10). Emenda o [ADR-0121](0121-primeiro-uso-com-time-pronto.md) (o primeiro uso) e o [ADR-0150](0150-provedor-de-pagamento-atras-de-uma-porta-e-stripe-por-fetch.md) (o retorno do checkout).

## Contexto

O primeiro uso do ADR-0121 era um diálogo de três passos por cima da home do Metis, que fechar escondia. O fundador quer o primeiro acesso do Owner em página inteira, antes de Work, com o conhecimento e a escolha do plano dentro do app, e o checkout da Stripe voltando para o fim do trilho. O retorno do checkout era fixo em Manage → Billing (`?outcome=` sem mais nada). A revisão Codex pediu que o destino da volta seja gerado pelo servidor e ligado ao workspace, à sessão e à pessoa, que a volta, a confirmação pelo webhook e o cancelamento sejam distintos, e que todos os passos pulados, "from scratch", a falta de Room e a prioridade do convite tenham resposta.

## Decisão

- **Cinco passos, cada um com a coluna que diz quando terminou.** `company` (`company_answered_at`: nome do workspace, área da empresa e uma frase) → `team` (`team_chosen_at`: um ou mais modelos de time, ou "Start from scratch") → `knowledge` (`knowledge_step_done_at`) → `invite` (`invite_step_done_at`) → `plan` (`plan_step_done_at`) → `done`. O passo vem de `getOnboarding`, como no ADR-0121: recarregar ou trocar de aparelho retoma no mesmo passo. Cada coluna é gravada uma vez, por `UPDATE … WHERE … IS NULL`: pela ação do Owner na página, ou, para `team`, `knowledge` e `invite`, pelos dados que o passo pede já existirem (um agent; um arquivo na Company, que cria a Connection de Files, uma Connection de conhecimento ou uma Tool; um convite ou uma segunda pessoa), que a leitura grava como o fim do passo; a leitura que tentou gravar relê a linha, tenha vencido ou não, para nunca responder um passo já encerrado. O primeiro modelo de time e o fim do passo de time são gravados juntos, numa transação com a linha travada (`SELECT … FOR UPDATE`): dois modelos aplicados ao mesmo tempo encerram o passo uma vez, com o desfecho do modelo que fica gravado. `plan` termina só por escolha explícita: "Continue on Trial", ou "Continue" depois da volta do checkout.
- **Página inteira, sem fechar.** Na home de Work, o Owner com o trilho aberto vê a página no lugar de Work. Todo passo tem "Skip" (ou "Start from scratch" no time), e o pulo fica gravado; não há "fechar por esta visita". O "Create your team" do checklist abre a mesma página só com o passo de time.
- **Área e nome.** A área é uma lista fechada (`support`, `sales`, `marketing`, `operations`, `product`, `engineering`, `other`), com `CHECK` no banco; ela escolhe o primeiro modelo de time mostrado. O nome do workspace pode ser trocado no passo, pelo repositório de `identity`.
- **Fim do trilho.** A leitura traz `landingRoomId`: a Room ativa do primeiro modelo aplicado (`teamTemplate`), se o Owner é membro ativo dela; senão a General, nas mesmas condições; senão `null`, e Work abre na home. Assim todos os passos pulados, "from scratch" e um time que não coube na Room terminam na General.
- **Plano.** O passo mostra o Trial em destaque, com os créditos e o fim, e os planos que o checkout vende (do `GET /billing`). Sem provedor de pagamento, só o Trial. "Choose <plano>" abre o checkout com `returnTo: "onboarding"`.
- **Volta do checkout ligada (emenda ADR-0150).** `POST /billing/checkout` aceita `returnTo` numa lista fechada (`billing`, padrão, ou `onboarding`); a recarga volta sempre a Billing. O servidor gera uma referência aleatória de uso único, guardada no Valkey por dois dias com o workspace, a pessoa, o hash do id da sessão (que a porta de identidade passa a expor, `IdentitySession.sessionId`) e o destino (`issueCheckoutReturn`), e a põe nos endereços de sucesso e cancelamento. `GET /billing/checkout/return?outcome&ref` (com sessão, como antes) só leva ao destino com o resultado (`/manage/billing?checkout=…` ou `/?checkout=…`) a mesma sessão, da mesma pessoa, no mesmo workspace, e só então consome a referência; sem referência, repetida, de outra sessão (até da mesma pessoa), de outra pessoa ou de outro workspace, a volta cai em `/` sem resultado, e a tentativa recusada não gasta a referência da sessão certa. O navegador nunca escolhe o destino.
- **Três estados distintos.** Voltar com sucesso não prova pagamento: o passo diz que espera o provedor confirmar o pagamento, sem dizer que ele foi recebido, com "Check again". Só o webhook muda o plano (ADR-0150); com o plano pago lido de `GET /billing`, o passo diz que está confirmado. Cancelar volta ao passo dizendo que o Trial continua. Em todos, o Owner segue com "Continue".
- **Prioridade do convite.** Quem tem convite pendente entra no workspace que o convidou e não cria um (ADR-0173); o trilho só existe na linha `workspace_onboarding`, escrita na criação pela web, e só o Owner o lê (`canSetUpWorkspace`). Member, quem entrou por convite e workspaces antigos recebem 404.
- **Trilhos já começados.** A migration marca `knowledge` e `plan` como feitos em todas as linhas existentes: quem começou o trilho de três passos termina nele.
- **Checklist.** No Trial, mostra os créditos usados e o fim, de `GET /billing`.
- **Observabilidade.** `agora.onboarding.step.count{agora.onboarding.step, agora.onboarding.step_outcome=done|skipped}`, uma vez por passo e workspace: conta quem gravou a coluna do fim do passo (a ação do Owner ou a leitura que viu os dados), e o desfecho vem dos dados ou da escolha do plano. Um segundo modelo de time não conta de novo. Nunca o texto, o nome ou a pessoa (ADR-0014).
- **Chave live e Stripe falsa.** O checkout é testado com uma Stripe falsa na borda da rede no stack do e2e (`e2e/support/fake-stripe.ts`, apontada por `STRIPE_API_URL`, que a configuração recusa em produção) e com a chave de teste da Stripe no staging; a chave live continua barrada na configuração (`sk_test_`/`rk_test_`), decisão do fundador fora deste ADR.

## Alternativas rejeitadas

- **Destino da volta vindo do navegador (`returnTo=/caminho`):** é um redirecionamento aberto, mesmo filtrando caminhos internos, e não liga a volta a quem abriu o checkout.
- **Referência assinada (HMAC) em vez de Valkey:** pede um segredo novo no domínio e não é de uso único.
- **Ligar a volta a um cookie próprio em vez da sessão:** seria uma segunda identidade do navegador, paralela à sessão que a rota já valida.
- **Contar o passo na rota a cada chamada:** dois modelos de time contariam o passo duas vezes, e um passo terminado pelos dados (uma Tool ligada na Library) não contaria.
- **Concluir o passo do plano pela volta do checkout ou pelo plano pago:** a volta não prova pagamento, e o webhook chegando antes pularia o fim do trilho sem a pessoa ver a confirmação.
- **Manter o diálogo, só com mais passos:** fechar escondia o trilho por visita, e o plano e o conhecimento pediam espaço de página.

## Consequências

- Três colunas anuláveis em `workspace_onboarding` (migration 0127) e campos aditivos nos contratos (`OnboardingResponse.companyArea`, `landingRoomId`, passos `knowledge` e `plan`; `CompanyStepBody.area` e `name`; `PlanCheckoutBody.returnTo`; `CheckoutReturnQuery.ref`; `PlanStepBody`).
- Uma volta de checkout aberto antes do deploy, sem referência, cai em `/` sem o resultado; o plano continua vindo do webhook.
- Conectar uma Tool sugerida leva à Library → Tools; voltar à home retoma o trilho, que já conta o passo como feito pelos dados.

## O que reabre

A página de preços do site com `?plan=` (fatia 8 completa), a chave live da Stripe, ou medida do contador mostrando que um passo é pulado pela maioria.
