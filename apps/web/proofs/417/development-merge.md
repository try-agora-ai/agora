# Merge de development — PR #563

Merge de `origin/development` (`f149729a`) sobre `158efbea`, sem rebase. Nenhuma regra de produto nova.

## Conflitos

- `room-list.tsx`: mantidos retry/estado pendente de #556 e rótulo/estrutura de #557, com as quatro marcas e prioridade de #417.
- `room-list.test.tsx`: preservados ordem de teclado e `New Room`; ícone acessível no lugar do texto antigo de menção.
- `index.css`: preservados pulso e movimento reduzido das marcas e estilo da Room ativa de #557.
- `Work.approvals.test.tsx`: imagem `Approval needed` nas asserções, com primeiro ready, respostas fora de ordem e contagem 2/3 de leituras de #565.
- `Work.mentions.test.tsx`: espera da leitura, retorno à área Work e nome acessível da marca preservados.
- `docs/adr/README.md`: 0072 e 0073 em ordem; sem colisão, renumeração ou novo ADR.

Os merges automáticos de API, contratos, realtime e LikeC4 preservam os avisos de trabalho e a reconciliação. `Work.tsx` e `use-read-retry.ts` permanecem idênticos a development. QA usa `e2e/support/sidebar.ts` para trocar de Room. A jornada de permissões mantém a prova de suspensão, agora consultando a imagem acessível `No access`, como as demais jornadas de #417. O teste da matriz de marcas passou a fornecer o callback obrigatório de retry.

## Regressões e mutações

Os três casos novos em `Work.working.test.tsx` estendem os cenários de #565 aos avisos de trabalho: término anterior ao primeiro ready; leitura antiga chegando antes e depois da nova. O roteiro existente conta a leitura adicional do primeiro ready (seis leituras). A suíte web passou: **957 testes em 89 arquivos**, exit 0.

Mutações individuais executadas pelo autor nesta resolução; restauração entre cada uma:

| Retirada | Teste que detectou | Falha real |
| --- | --- | --- |
| Ligação de `agentWorking` na linha | `room-marks.test.tsx`: member, approvals=0, mentioned=false, working=true shows only Agent working | Não encontra `img`; 1 falhou e 5 passaram, exit 1. Restaurada antes da suíte web. |
| Releitura no primeiro ready | `Work.working.test.tsx`: the first ready clears working that ended before the subscription | `AssertionError: expected <span role="img" …>…</span> to be null`, exit 1. |
| Rejeição do snapshot antigo por geração | `Work.working.test.tsx`: a working snapshot arriving after the finished snapshot cannot restore Agent working | A imagem reaparece: `expected <span role="img" …>…</span> to be null`, exit 1. |
| `bg-current` do ponto compartilhado | `qa-agents.spec.ts`: presence tracks each browser and the sidebar marks an agent working in another Room | `background-color`: esperado `rgb(127, 207, 159)`, recebido `rgba(0, 0, 0, 0)`, exit 1. |
| Mesma mutação no estado de aprovação | `tools-and-agents.spec.ts`: the six steps of the actions and several agents demo, passo 2 | `background-color`: esperado `rgb(240, 180, 41)`, recebido `rgba(0, 0, 0, 0)`, exit 1. |

As duas jornadas do preenchimento falharam na mesma execução, nas asserções do próprio ponto de 8 px. As 28 mutações de implementação e a correção da rodada 1 continuam registradas em `mutations.json` e `review-r1.md`.

| Retirada adicional | Teste que detectou | Falha real |
| --- | --- | --- |
| CSS da Room ativa | `sidebar-by-area.spec.ts`: the approved sidebar widths and equal area segments apply in every area | Fundo esperado `oklch(0.318291 0.00910696 159.345)`, recebido `rgb(36, 92, 255)`, exit 1. Restaurada. |
| Callback de `Try again` da lista | `read-errors.test.tsx`: the Rooms list retries only its failed reading | Não encontra o heading `No Rooms yet` após clicar em Try again; exit 1. Restaurada. |

## Validação final

Todos os comandos acompanhados pelo autor até o fim em 2026-10-28, depois do merge `9df4f616`:

| Comando | Resultado |
| --- | --- |
| `bun install --frozen-lockfile` | Exit 0; 846 instalações conferidas em 1.029 pacotes, sem mudanças. |
| `bun audit --prod --audit-level=high` | Exit 0; 497 pacotes; nenhuma vulnerabilidade no nível solicitado, quatro abaixo dele. |
| `bun run --filter @agora/web test` | Exit 0; 957 testes, 89 arquivos. |
| `bun run test:e2e` | Exit 0; 54 passed (8.5m), suíte inteira, um worker. |
| `bun run verify` | Exit 0; 475 scripts + 653 API + 493 Connectors + 103 contracts + 1.125 domínio + 252 Run Worker + 87 telemetria + 957 web = 4.145 testes; lint, checks, tipos e builds. |
| `bun run arch:validate` | Exit 0; Valid (5 files). |
| `./scripts/smoke-images.sh` | Exit 0; api, web, run-worker, core, credentials and connectors images start with environment variables only. |

`bun run check:pr` passou na descrição do merge e é repetido após este registro, antes da atualização do PR. GitHub Actions suspenso por cobrança; os checks locais são o substituto solicitado.

## Limpeza

Mutações restauradas entre execuções; backups removidos. Os launchers encerraram processos, bancos e containers descartáveis das jornadas. O smoke removeu imagens, containers, rede e diretório sintético próprios. A infraestrutura própria `agora-wt-417`, iniciada nesta resolução, foi removida com `bun run worktree:remove-infra`. A configuração local permanece para infraestrutura própria; para rodar novamente, subir com `bun run infra:up`. Infraestrutura compartilhada preexistente preservada. Temporários de logs/descrição são removidos pelos caminhos exatos de mktemp depois de conferir o PR remoto. Permanecem branch, worktree e provas versionadas; sem processos iniciados por esta resolução em segundo plano. Sem merge do PR, nova revisão ou implantação.
