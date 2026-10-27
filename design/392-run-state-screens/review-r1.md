# #551 · Correções da primeira revisão

Rodada 1 recebida em 2026-10-27, sobre `b19e563c`, de `/home/acer-nitro/.config/agora/orchestrator/reviews/pr551-r1.md`. A revisão independente não aprovou: cinco bloqueantes e um ajuste não bloqueante. Este registro é a resposta do autor; não é uma nova revisão nem uma aprovação.

## Testes antes das correções

Comando por arquivo: `bun run --filter @agora/web test room-run-controls.test.tsx`.

- Corrida da retirada de A com o diálogo de B aberto: **1 failed, 15 passed**; `expect(element).toBeEnabled()` falhou no Cancel de B. O envio, o indicador e os erros agora pertencem a cada run.
- Recusa com apenas um pedido queued carregado e `queueLimit: 5`: o teste falhou por asserção antes da adição ao contrato e da propagação até o compositor. Repondo exatamente o `room-view.tsx` anterior, com o contrato novo, a asserção mostrou **Expected: Atlas already has 5 requests waiting here. […] / Received: Atlas already has 1 requests waiting here. […]**.
- A rota também foi vista vermelha antes da correção: `bun run --filter @agora/api test room-agents.routes.int.test.ts` deu **1 failed, 12 passed**, porque `queueLimit: 5` faltava na resposta validada com `Problem`. Depois: **13 passed**.
- Botão em envio: o teste `Stop keeps its label and spinner while the stop is pending` falhou porque não existia botão chamado Stop. Agora permanece Stop, desabilitado e com spinner.

## Mutações detectadas

Cada mutação foi aplicada isoladamente, executada e desfeita antes da validação final. Os filtros abaixo são passados ao comando por arquivo, com `-t`.

| Mutação | Teste/filtro | Resultado vermelho |
| --- | --- | --- |
| Fazer qualquer run ocupado controlar o diálogo selecionado (`busy.size > 0`) | `pending queue removal` | Exit 1: Cancel de B desabilitado, `toBeEnabled()` falha. |
| Bloquear o envio de B enquanto qualquer outro envio está em curso | `pending queue removal` | Exit 1: só a chamada de A existe, mas a asserção exige também a parada de B. |
| Repor o aviso anterior, que conta o histórico parcial da Room | `server limit` | Exit 1: aviso diz 1, esperado literal 5; o rascunho continua editável. |
| Retirar `run.triggerSeq === event.seq` | `each request to the same agent` | Exit 1: o segundo pedido recebe Stop do primeiro run. Sem mutação, a retirada vai ao segundo run e a parada ao primeiro, conferidas pelos endereços POST. |
| Retirar `member.status === "active"` | `suspended member` | Exit 1: **3 failed**; aparecem Remove from queue, Stop e Stop, nos estados queued, working e awaiting_approval. |
| Contar todos os eventos entre pedido e resposta, como a mutação já detectada pelo revisor | `counts only intervening` | Exit 1: a referência deixa de mostrar o esperado literal `· 1 newer message`. |
| Repor `submittingLabel="Stopping…"` | `keeps its label` | Exit 1: falta o botão Stop durante o envio. A presença do spinner também é exigida. |

Sem mutações: **22 testes do arquivo e 821 testes da web passaram**; **641 testes da API e 102 de contracts passaram**. A execução seletiva usa filtros para identificar cada mutação; as suítes completas não têm testes pulados nem retries.

## Contrato e permissão

O fundador pré-aprovou a adição opcional de `queueLimit` ao `Problem` de `agent_queue_full`. A API o preenche com `deps.agentRequestCaps.agentMaxQueuedRuns`; a web usa o número da recusa, nunca o histórico local. Respostas antigas sem o campo continuam usando `detail`. A issue #392 registra essa ampliação autorizada de escopo. Nenhuma migration, dependência ou regra de produto mudou.

A regra de membro ativo e o vínculo por `triggerSeq` já estavam corretos: os novos testes protegem esses dois caminhos sem alterar a regra.

## Capturas corrigidas

`stop-stopping.png`: capturada com aprovação em `executing`, Stop desabilitado com spinner e explicação da ação em curso. `stopped-after-an-action.png`: capturada só depois de o app exibir a linha de parada junto de “Created an issue in Linear”, sem diálogo e sem resposta de agent. Ambas em 1440 × 900, Vite 5330, API, Temporal, cofre, Core, Run Worker e bancos reais; apenas os terceiros e a identidade de demonstração eram falsos. Conferidas visualmente contra os dois PNGs correspondentes da #381. O README descreve o cenário e as diferenças de dados e shell já aceitas na implementação.

## Ajuste encontrado pelo CI local

A primeira execução de `verify` parou com exit 1 em `no-hard-delete.unit.test.ts`: o scanner textual interpretou `Set.delete(run.runId)` no hook como `db.delete(run)`. O parâmetro foi renomeado para `targetRun`, deixando explícito que se trata do run alvo da requisição; o teste não foi modificado nem desativado. O teste de proteção e o arquivo de controles foram reexecutados, seguidos de uma nova execução completa de `verify`.

## Resultado final do CI local

Executado em primeiro plano e até o fim, com a versão final do código:

| Passo | Resultado |
| --- | --- |
| `bun install --frozen-lockfile` | Exit 0: 846 installs, 1029 packages, sem alterações. |
| `bun audit --prod --audit-level=high` | Exit 0: 497 pacotes conferidos, nenhuma vulnerabilidade no nível exigido; quatro abaixo de high. |
| `bun run verify` | Exit 0: 3.947 testes e todos os builds. Scripts 456, API 641, Connectors 493, contracts 102, domínio 1.103, Run Worker 245, telemetria 86, web 821. |
| `bun run arch:validate` | Exit 0: Valid (5 files). |
| `./scripts/smoke-images.sh` | Exit 0: as seis imagens sobem só com variáveis de ambiente. Repetido após o ajuste do nome do parâmetro. |
| `bun run check:pr <arquivo>` | Exit 0: branches, modelo, proteção dos testes, dependências e commits conferidos. |
| `bun run test:e2e e2e/qa-agents.spec.ts --workers=1` | Exit 0: 5 passed (1,7 min), sem retries. |

A primeira falha de verify está descrita acima; a execução final completa passou. Não houve merge nem solicitação de nova revisão independente.
