# ADR-0132: Feature de workspace é uma linha no banco da API, de uma lista fechada em código, ligada pelo operador por um comando

Status: proposta
Data: 2026-11-19
Origem: #1159, fatia 1 do #1071. Respostas às perguntas do plano em 2026-11-18 (F1), dadas pelo orquestrador por delegação do fundador.

## Contexto

Os modelos de assinatura são liberados hoje por uma allowlist em variável de ambiente (`SUBSCRIPTION_WORKSPACE_IDS`, ADR-0076). Mudar a lista pede um deploy de dois serviços, e nada registra quando e para quem ela mudou. O #1071 pede que eles sejam uma feature por workspace, ligada sem deploy. É a primeira flag por workspace do Ágora, então a forma vira regra aqui.

## Decisão

- **Uma linha por vez em que a feature foi ligada.** Tabela `workspace_feature` no banco da API (`id`, `workspace_id`, `feature`, `created_at`, `status`, `disabled_at`), com no máximo uma linha `enabled` por workspace e feature (índice único parcial). Ligar insere; desligar marca `status = 'disabled'` com `disabled_at`, sem apagar, e uma constraint liga a data ao estado final (ADR-0024). As linhas ficam como o histórico da feature: religar cria outra. Ligar de novo o que está ligado e desligar o que está desligado não fazem nada.
- **Lista fechada em código.** As features possíveis são `WORKSPACE_FEATURES`, no módulo `policy`, e o banco confere o mesmo conjunto por `check`. Feature nova entra na lista, no `check` (pela migration gerada) e no glossário no mesmo pull request. Hoje só existe `subscription_models`.
- **Desligada por padrão.** Sem a linha, a feature está desligada. A decisão é do `policy`, por `canUseFeature(facts, feature)`, sobre os fatos carregados (`findWorkspaceFeatures`). Quem consome a flag (catálogo, rotas, tela, Run) chama o `policy`, nunca a tabela.
- **Só o operador muda.** Comando da API, no molde do convite de cadastro (ADR-0127): `bun run ops:feature on|off <workspace_…> <feature>` e `list <workspace_…>`; no contêiner, `railway ssh --service api` e `node dist/workspace-features.mjs …`. O workspace inexistente é recusado, e o texto mal digitado mostra o uso sem mudar nada.
- **Quem ligou não é guardado na linha.** O operador não é uma pessoa do produto (não há papel acima dos workspaces). O comando registra `workspace feature enabled` e `workspace feature disabled` no log, com `workspaceId` e `feature`, sem id nem e-mail de pessoa.

## Alternativas rejeitadas

- **Rota HTTP de operador com token próprio (F2)**: dá para ligar sem acesso ao contêiner, mas cria uma rota e um segredo novos para uma flag. Entra quando houver uma segunda flag ou outra pessoa operando.
- **Serviço externo de flags (PostHog, Unleash, GrowthBook) atrás de uma porta (F3)**: dependência nova e mais um lugar com dado de workspace, para uma flag.
- **Continuar com a variável de ambiente (F4)**: muda só com deploy, sem registro, e é o que o #1071 pede para retirar.
- **Coluna booleana em `workspace`**: cada feature viraria uma migration de coluna, e a tabela do Better Auth (ADR-0020) ganharia campos que não são do workspace como produto.
- **Guardar `enabled_by`**: o operador não tem id no produto; um texto livre seria um dado de pessoa sem dono.

## Consequências

- O ADR-0076 continua valendo até a fatia 4 do #1071: nesta fatia nada consome a flag, e a allowlist por variável segue em uso no staging.
- Ligar ou desligar não avisa os processos em execução; quem consome a flag a lê a cada decisão, no banco.
- Reabre esta decisão: uma segunda pessoa operando, uma flag que precise de porcentagem ou de regra por pessoa, ou dezenas de flags.

## Como é conferido

`packages/domain/src/modules/policy/can-use-feature.unit.test.ts`, `packages/domain/src/modules/identity/workspace-feature.int.test.ts` (dois workspaces, repetição, workspace inexistente, linha de log sem pessoa) e `apps/api/src/workspace-features-command.int.test.ts`.
