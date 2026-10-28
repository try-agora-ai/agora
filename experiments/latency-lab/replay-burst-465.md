# Replay pós-reconexão — investigação da #465

Medições de 28/10/2026 para o PR #577. As três alterações experimentais foram rejeitadas e revertidas: nenhuma melhorou suficientemente as medidas para substituir a implementação publicada em 17be6eff. O replay leve ainda bloqueia o aceite.

## Método

Node 24.18.0; Chromium 156.0.8078.4; build de produção. Base f0bef6cf, antes da issue. Célula leve: API e domínio reais do laboratório #516, Postgres e Valkey próprios do worktree (5440/6387), sem agent, RTT acrescentado 0, CPU 1×. Cada amostra cria uma Room e um contexto, grava 50 mensagens, abre a web, aguarda o ready e o frame, fecha o EventSource real, grava mais 100 mensagens e aciona seu onerror. A preparação grava pelo caso de uso real; o trecho medido entrega SSE real. O browserProbe mede do próximo ready ao requestAnimationFrame posterior à inclusão de LAB150 no DOM. Os textos LAB são sintéticos.

20 observações por versão em cada passada, com ordem alternada e invertida a cada repetição, sem descartar outliers. Percentis por posto mais próximo, como no laboratório: p95 é a 19ª observação. /proc/loadavg foi lido após cada amostra. Afinidade idêntica nas versões de cada passada e limite de 295 s. As fontes da base foram substituídas somente durante seu build e restauradas byte a byte em finally. Os builds ficam separados; a API é a mesma para as versões da passada. Todos os recursos são aguardados no fechamento.

## Replay leve: todas as passadas

| Passada | CPUs | Versão | n | p50 (ms) | p95 (ms) | loadavg 1 min (mín.–máx.) |
| --- | --- | --- | ---: | ---: | ---: | --- |
| first | 0–7 | base | 20 | 38.7 | 67.3 | 12.01–16.28 |
| first | 0–7 | pr | 20 | 35.8 | 96.9 | 12.10–16.40 |
| final | 0–7 | base | 20 | 46.7 | 87.1 | 19.48–26.78 |
| final | 0–7 | fix | 20 | 52.6 | 92.1 | 19.28–26.78 |
| lean-pass | 0–7 | base | 20 | 50.1 | 78.2 | 17.94–25.13 |
| lean-pass | 0–7 | pr | 20 | 49.5 | 99.4 | 17.94–25.68 |
| lean-pass | 0–7 | lean | 20 | 50.1 | 98.1 | 18.43–25.68 |
| matched-affinity | 8–11 | base | 20 | 43.7 | 75.7 | 12.79–18.00 |
| matched-affinity | 8–11 | pr | 20 | 36.4 | 70.1 | 12.74–17.92 |
| matched-affinity | 8–11 | lean | 20 | 50.0 | 80.5 | 12.74–17.92 |
| accepted | 8–11 | base | 20 | 26.3 | 114.1 | 4.48–14.15 |
| accepted | 8–11 | pr | 20 | 27.9 | 75.1 | 4.48–14.14 |
| direct-pass | 8–11 | base | 20 | 39.5 | 200.6 | 8.19–29.38 |
| direct-pass | 8–11 | pr | 20 | 30.6 | 119.4 | 8.19–27.94 |
| direct-pass | 8–11 | direct | 20 | 30.8 | 162.7 | 8.19–28.19 |

Versões: base = anterior à issue; pr = publicação 17be6eff; fix = flushSync; lean = drain síncrono geral; direct = drain síncrono somente no fim conhecido. As três últimas foram descartadas. Não se misturam amostras ou afinidades para produzir um percentil.

A passada accepted bateu 30 ms no PR (27,9 ms), mas a base ficou em 26,3 ms. A última passada ficou em 30,6 ms no PR contra 39,5 ms na base, com p95 de 119,4 contra 200,6 ms. Isso substitui a comparação anterior em rodadas em série (52,5 → 68,9 ms), mas não prova ausência de regressão em todas as condições: as caudas das duas primeiras passadas pioraram. A carga explica parte da variação; as medições não isolam causalmente toda a diferença no replay leve. O PR continua em draft.

### Tentativas rejeitadas

1. Drain sem Promise intermediária e flushSync no fim conhecido. O teste viu um evento quando esperava três no mesmo callback, antes da implementação; passou depois. Base 46,7/87,1 ms; variante 52,6/92,1 ms. Revertida.
2. Drain síncrono geral, preservando a serialização das leituras de buracos. O teste viu [] quando esperava [[2, 3]], antes da implementação; passou depois. Na afinidade original: base 43,7/75,7; PR 36,4/70,1; variante 50,0/80,5 ms. Revertida.
3. Drain antecipado somente no fim conhecido, mantendo o caminho original dos eventos ao vivo. O teste falhou pela mesma asserção antes e passou depois. Base 39,5/200,6; PR 30,6/119,4; variante 30,8/162,7 ms. Revertida.

Os testes experimentais e o código correspondente foram revertidos juntos. Nenhum teste publicado foi removido ou enfraquecido.

## Perfil pesado

500 mensagens carregadas, 100 eventos em tasks separadas por setTimeout(0), CPU 4×, viewport mobile e RTT de API de 150 ms. A condição e o gerador são os de measure:web. O transporte é artificial, como na auditoria. O ready da fixture tem rooms: []: usa o fallback com prazo de 50 ms. O servidor real anuncia o fim do replay e permite aplicar um lote único.

Os timers encadeados fazem a rajada ocupar vários frames. Por isso 8 ou 9 lotes no perfil pesado não contradizem o teste de 100 entregas dentro de um frame, que exige um commit.

| Captura | Total (ms) | Entrada (ms) | Drain (ms) | Merge (ms) | Enfileirar estado (ms) | Lotes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Trace normal | 1.111,0 | 0,8 | 0,6 | < 0,1 | 1,0 | 8 |
| React Profiler, captura separada | 2.282,5 | 1,3 | 0,5 | < 0,1 | 0,1 | 9 |

No trace normal, CDP registrou 457,2 ms de script, 53,1 ms de layout e 29,8 ms de recálculo de estilos. O log medido acima soma 2,4 ms; o restante do total inclui espera entre tasks, frames, pintura e trabalho do navegador. Não atribuí esse restante inteiro ao React.

No build de produção com react-dom/profiling, a raiz registrou 14 commits: 478,2 ms de render, dos quais 446,6 ms em RoomConversation; a fase de commit/layout até o callback do Profiler somou 192,5 ms. Há commits de bailout com render próximo de zero. Não some essas medidas ao trace normal: o Profiler altera o tempo e a quantidade de lotes.

As sondas temporárias medem receive, drain, o updater do merge e a chamada de setEvents. O Profiler envolve a raiz e a conversa. Todos os aliases, wrappers e sondas foram removidos após cada build.

A #465 cuida de acumular e aplicar o log ordenado, preservar cursor e buracos e reduzir commits. A #467 herda o render repetido das mensagens e dos derivados da conversa e o DOM/layout causado por essas atualizações. A meta fim a fim de ≤ 1 s do épico permanece. A espera dos timers do gerador não é custo do algoritmo do log.

## Amostras da última passada

base, em ms, na ordem de execução:

39.5, 33.9, 23.6, 23.8, 42.7, 40.6, 27.2, 25.0, 25.8, 54.1, 41.4, 24.8, 24.2, 36.5, 116.1, 208.6, 120.8, 137.6, 116.6, 200.6

pr, em ms, na ordem de execução:

31.3, 34.1, 26.1, 34.0, 22.7, 25.1, 30.6, 27.5, 30.5, 29.2, 28.6, 29.3, 35.3, 24.1, 72.7, 102.1, 151.1, 119.4, 109.3, 110.9

direct, em ms, na ordem de execução:

31.6, 33.4, 34.4, 27.4, 29.1, 26.9, 23.5, 29.7, 25.7, 99.2, 30.8, 25.2, 21.5, 28.3, 64.2, 163.3, 154.0, 162.7, 121.9, 111.6

## Roteiro versionado

`bun run measure:web --profile mobile` terminou com exit 0, cinco amostras e afinidade efetiva 8–11. Rajada em ms: 1283.5, 1449.7, 1116.6, 1115.9, 1098.9. Mediana: 1.116,6 ms; 1 POST /read em cada amostra. O teto fim a fim de 1.000 ms continua não atingido. A referência anterior da mesma branch foi 3.079,5 ms, mas foi medida com carga maior; essa diferença não é uma nova otimização de código.

## Parsing e entrega incluídos no pipeline

Nova captura n = 5 com trace normal, mesmos 500 eventos carregados, 100 novos e CPU 4×. O callback inteiro de room.event inclui JSON/Zod, deduplicação, fila e timers; a coluna entrada é uma parte dele, não um custo adicional. O total do pipeline é a união dos intervalos, para não somar duas vezes o merge quando ele roda dentro de setEvents.

| Amostra | Total até frame (ms) | Parsing e entrega (ms) | Entrada na fila (ms) | Drain (ms) | Merge (ms) | Enfileirar estado (ms) | Pipeline, sem sobreposição (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 1035.0 | 11.2 | 1.1 | 0.0 | 0.0 | 0.2 | 11.4 |
| 2 | 1080.9 | 9.2 | 0.7 | 0.3 | 0.0 | 0.1 | 9.6 |
| 3 | 1126.3 | 9.6 | 0.0 | 0.1 | 0.0 | 0.1 | 9.8 |
| 4 | 1194.4 | 17.1 | 0.5 | 0.0 | 0.1 | 0.7 | 17.9 |
| 5 | 1181.9 | 15.5 | 0.9 | 0.1 | 0.0 | 0.6 | 16.2 |

Pipeline: mediana 11.4 ms, máximo 17.9 ms. A precisão do relógio arredonda alguns merges a 0,0 ms; isso não significa trabalho inexistente. Load average de 1 min: 3.13 a 3.45.

O orçamento proposto para o trabalho específico da #465 é mediana ≤ 16 ms por 100 eventos, medido por esses intervalos sem sobreposição. A contagem de commits continua comprovada separadamente pelo teste com React Profiler. A meta fim a fim de ≤ 1 s permanece no épico e o custo da conversa é herdado pela #467; a meta leve de 30 ms não foi relaxada.
