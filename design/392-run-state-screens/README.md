# #392 · Estados dos runs na Room

Capturas do app real em Vite na porta **5330**, em 1440 × 900, conferidas contra [`design/381-several-agents`](../381-several-agents/README.md). Foram usados API, Postgres, Valkey, Temporal, Core, cofre e Run Worker reais, com bancos descartáveis; somente identidade de demonstração, modelo e MCP do Linear eram falsos. A infraestrutura compartilhada do checkout principal permaneceu de pé.

Os componentes seguem `labels.pen`, `lines.pen` e `composer.pen` da #381: `RunLabel` (`state`, visão de membro ou leitor), `SystemLine`, `ReplyQuote`, `WorkingLine` e `ConfirmDialog`. Os tokens vêm da biblioteca aprovada e do CSS existente. Tool e Tools usam maiúscula conforme a #486.

| Estado | Captura do app |
| --- | --- |
| Mesmo agent, segundo pedido na fila | [same-agent-queued.png](png/same-agent-queued.png) |
| Três trabalhando e quarto na fila | [three-working-one-queued.png](png/three-working-one-queued.png) |
| Espera por outro agent | [two-agents-one-waiting.png](png/two-agents-one-waiting.png) |
| Aguardando aprovação | [awaiting-approval.png](png/awaiting-approval.png) |
| Aprovação aguardando, conversa rolada e outro agent trabalhando | [awaiting-approval-scrolled-up.png](png/awaiting-approval-scrolled-up.png) |
| Owner leitor sem gestos | [owner-reading.png](png/owner-reading.png) |
| Confirmação de parada | [stop-confirm.png](png/stop-confirm.png) |
| Parada esperando uma ação MCP em curso | [stop-stopping.png](png/stop-stopping.png) |
| Parada com ação executada | [stopped-after-an-action.png](png/stopped-after-an-action.png) |
| Parada sem ação | [stopped-nothing-done.png](png/stopped-nothing-done.png) |
| Retirada da fila | [removed-from-queue.png](png/removed-from-queue.png) |
| Resposta com quatro mensagens no meio | [answer-4-newer-messages.png](png/answer-4-newer-messages.png) |
| Clique na referência e destaque do pedido | [answer-went-to-request.png](png/answer-went-to-request.png) |
| Fila cheia, rascunho conservado | [composer-queue-full.png](png/composer-queue-full.png) |
| Quatro menções, rascunho conservado | [composer-too-many-agents.png](png/composer-too-many-agents.png) |

As pessoas, Rooms e mensagens são dados fictícios. A navegação Work/Library, o menu do workspace, o perfil e o botão Collections já presentes em `development` aparecem nas capturas; o shell antigo dos PNGs da #381 não foi reintroduzido. Os cartões de aprovação pertencem à #391 e a seção Tools no painel da Room à #422, conforme a decisão 7.

As três jornadas dos achados 1 a 3 do QA estão em `e2e/qa-agents.spec.ts`, com mais duas verificações de layout e teclado. Execute `bun run test:e2e e2e/qa-agents.spec.ts --workers=1`. Os componentes, estados, recusas, reenvio idempotente e a corrida SSE/HTTP são conferidos por `apps/web/src/components/agora/room-run-controls.test.tsx`.

## Correção da rodada 1 do PR #551

As capturas `stopped-after-an-action.png` e `stop-stopping.png` foram refeitas em 2026-10-27 no app real, Vite 5330, em 1440 × 900. A pilha descartável usou Postgres e Valkey próprios da worktree. O run pediu `create_issue`, Helena aprovou pela API, e a parada foi enviada enquanto a aprovação estava em `executing`. A ação MCP terminou antes da parada; o evento confirmado trouxe a ação executada. Só identidade, modelo e servidor MCP de demonstração eram falsos.

A captura final agora mostra, visíveis na mesma imagem, **“Helena Prado stopped Atlas.”** e **“Created an issue in Linear”**, sem resposta de agent, sem rótulo de run encerrado e sem Try again. A captura durante o envio mantém **Stop com spinner**, Cancel desabilitado e a explicação da ação em curso. O roteiro automatizado exigiu esses estados antes de capturar e encerrou toda a pilha no `finally`.

Comparação visual com `381-several-agents/png/room-several-agents-stopped-after-an-action-pending-founder-approval.png` e `room-several-agents-stop-stopping-pending-founder-approval.png`: linha de parada e ação abaixo dela, junto ao fim da conversa; diálogo em y=300, com Stop e spinner. Os nomes e o texto do pedido são fictícios; Helena vê o próprio pedido, portanto o balão usa o lado de autoria própria já existente no app. O shell Work/Library e a maiúscula de Tool seguem as decisões já registradas acima.

Os achados, os testes vermelhos e as mutações repetidas estão em [review-r1.md](review-r1.md). Não houve segunda revisão nesta execução.
