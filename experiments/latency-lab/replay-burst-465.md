# Replay pós-reconexão — investigação da #465

## Rodada 1 — correções e medições de 29/10/2026

Esta seção atualiza a investigação do PR #577. O material de 28/10 abaixo é histórico: o perfil pesado antigo usava `ready.rooms: []` e não comprova o orçamento do caminho com fim anunciado. A meta leve de 30 ms e o teto fim a fim de 1 s permanecem.

### Correções e prova por asserção

- O teste do prazo conhecido executa `start(1)`, `replay(3)` e `receive([2])`: nenhum lote aos 49 ms e `[[2]]` aos 51 ms. Passa no código publicado; retirar o deadline apenas dos replays conhecidos dá `expected [] to deeply equal [[2]]`. Antecipá-lo para 49 ms também falha, na primeira asserção.
- Um `ready` válido sem a Room encerra a espera de fim desconhecido usando a posição aplicada como limite, sem avançar o cursor. Antes da correção, o teste do hook esperava `[1, 2]` e recebia `[1]`, sem avançar o relógio. Depois, passa. A correção está na entrega do `ready` em `realtime`, mantendo o algoritmo do lote.
- O fixture anuncia as Rooms solicitadas e o `lastSeq` atual. O roteiro configura 600 **antes** de provocar a reconexão, e não depois do `ready`. O teste no navegador falhou pela asserção de ausência do fim 600 antes dessa correção.
- Os testes do hook começam com `ready` real de seq 1 e anunciam 101 na reconexão; o caso sem Room permanece como regressão específica. O teste sem avançar timers exige um commit ao receber o último seq.

Dez mutações, uma por vez, todas detectadas por asserção (exit 1) e restauradas byte a byte antes da seguinte:

| Mutação | Teste que falhou |
| --- | --- |
| Deadline apenas quando o fim é desconhecido | `an incomplete known replay flushes at the 50 ms deadline` |
| Deadline de 49 ms | `an incomplete known replay flushes at the 50 ms deadline` |
| Não notificar a Room omitida do ready | `a Room omitted from ready resumes live events without a batch timer` |
| Usar o cursor no lugar do fim anunciado | `a replay with an advertised end commits without waiting for another timer` |
| O hook descartar o fim anunciado | `a replay with an advertised end commits without waiting for another timer` |
| Fixture voltar a emitir rooms vazio | `ready advertises each subscribed Room's current last seq before delivering events` |
| Fixture congelar lastSeq em 500 | `ready advertises each subscribed Room's current last seq before delivering events` |
| Não cancelar o timer de silêncio ao fechar | `closing settles the queued batch and ignores later deliveries` |
| Não cancelar o deadline ao fechar | `closing the Room cancels its queued batch before it reads a gap` |
| Roteiro deixar o fim em 500 na reconexão | `the report attributes 250 px layout shifts to pagination and typing separately` (asserção específica do fim 600) |

Após restaurar: 45 testes focados da web, 3 da sonda e 2 do roteiro no navegador passaram. As mutações são validação do autor, não outra revisão independente.

### Rajada pesada com fim anunciado

Mesmo gerador de `measure:web`: 500 mensagens, 100 eventos em tasks separadas com `setTimeout(0)`, CPU 4×, gzip, viewport mobile, RTT de API 150 ms, afinidade efetiva 8–11. `ready` anuncia a Room com fim 600. Node 24.18.0, Chromium 156.0.8078.4. Cada passada contém cinco amostras. O teste de um commit exige entregas no mesmo quadro; o gerador pesado ocupa vários quadros e cruza o deadline de 50 ms, portanto pode produzir vários lotes mesmo com fim conhecido.

`bun run measure:web --profile mobile` terminou com exit 0 e limpeza concluída. Tempos sem instrumentação: **2319,9; 2474,6; 2200,0; 3133,0; 2149,7 ms**, p50 **2319,9 ms**, um POST `/read` por amostra. Leituras de carga durante essa execução ficaram entre 15,59 e 21,54; não são um controle por amostra. O teto fim a fim de 1 s continua excedido nesta condição. A troca do fixture e a carga impedem atribuir a diferença para 28/10 a uma otimização.

Captura separada com `react-dom/profiling`; um efeito de layout observa os commits em que a lista do log mudou, e o callback do Profiler da raiz identifica o mesmo commit. Os commits adicionais da raiz incluem status e leitura e são contados separadamente.

| Amostra | Tempo instrumentado (ms) | Commits do log | Commits da raiz na janela observada | Render nos commits com mudança do log (ms) | Commit/layout até o callback nesses commits (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 6404,2 | 10 | 18 | 1350,1 | 399,8 |
| 2 | 5104,0 | 9 | 16 | 919,4 | 318,2 |
| 3 | 7182,6 | 11 | 19 | 1312,3 | 391,2 |
| 4 | 6033,8 | 10 | 18 | 1219,2 | 397,0 |
| 5 | 4395,5 | 9 | 16 | 885,7 | 298,7 |

Carga antes/depois de cada amostra: 25,22/20,97; 20,97/19,05; 19,05/20,02; 20,02/23,06; 23,06/27,25. A janela observada vai do `ready` até a espera pela confirmação de leitura; os commits do log são somente os que mudaram a lista. As medianas dos commits com mudança do log são 1219,2 ms de render e 391,2 ms de commit/layout. Isso mede a raiz, não isola `RoomConversation`; não atribuí todo o custo exclusivamente à conversa. O Profiler muda o custo e o agendamento: não somar suas medidas ao roteiro sem instrumentação.

Outra captura, sem Profiler, mede parsing/entrega, entrada na fila, drain, merge e chamada de `setEvents`. São tempos de parede: preempção do processo também pode alongar um intervalo. A união evita somar duas vezes intervalos aninhados.

| Amostra | Até o frame (ms) | Parsing/entrega (ms) | Fila, incluída na entrega (ms) | Drain (ms) | Merge (ms) | Enfileirar estado (ms) | União do pipeline (ms) | Loadavg antes/depois |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 1 | 4712,5 | 74,6 | 14,9 | 2,0 | 0,4 | 0,4 | 77,0 | 28,64/30,93 |
| 2 | 2419,8 | 52,5 | 5,6 | 7,2 | 0,7 | 1,3 | 60,3 | 30,93/25,93 |
| 3 | 3273,7 | 82,2 | 12,8 | 3,9 | 0,3 | 0,6 | 86,3 | 25,93/22,53 |
| 4 | 2784,8 | 43,3 | 2,9 | 4,7 | 0,1 | 0,9 | 48,0 | 22,53/23,26 |
| 5 | 2374,7 | 38,0 | 2,0 | 4,2 | 0,0 | 1,9 | 42,2 | 23,26/21,23 |

A mediana de 60,3 ms **não comprova a meta de 16 ms** neste caminho e nesta carga. O 11,4 ms anterior mediu o fallback. Não relaxei a meta nem converti essa passada carregada em prova de ausência de regressão.


Uma segunda passada completa do pipeline começou após o replay leve. Não foi mesclada à primeira. A carga subiu durante a terceira amostra; conservaram-se as cinco:

| Amostra | Até o frame (ms) | Parsing/entrega (ms) | Fila (ms) | Drain (ms) | Merge (ms) | Estado (ms) | União (ms) | Loadavg antes/depois |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 1 | 1266,8 | 14,5 | 0,9 | 1,5 | 0,0 | 1,0 | 16,0 | 5,50/5,74 |
| 2 | 1249,1 | 11,7 | 0,6 | 0,6 | 0,0 | 0,1 | 12,3 | 5,74/5,30 |
| 3 | 2252,9 | 34,5 | 4,9 | 5,1 | 0,2 | 1,3 | 39,7 | 5,30/11,23 |
| 4 | 1421,8 | 17,9 | 2,5 | 2,0 | 0,5 | 0,8 | 20,4 | 11,23/11,96 |
| 5 | 1713,4 | 30,3 | 1,0 | 2,2 | 0,5 | 1,6 | 32,6 | 11,96/12,69 |

União p50 **20,4 ms**; frame instrumentado p50 **1421,8 ms**; um POST de leitura por amostra. As duas amostras integralmente abaixo de loadavg 8 tiveram 16,0 e 12,3 ms, mas n=2 não comprova a meta em cinco execuções. A meta continua pendente de validação no caminho corrigido. Não selecionei só essas duas nem relaxei o orçamento.

### Replay leve: janela e comparação

A espera formal começou às 08:16:32 de São Paulo (11:16:32 UTC), com limite de 30 minutos, depois de encerrar o CI e as capturas anteriores. A carga caiu abaixo de 8 e a coleta começou às 08:24, terminando às 08:26. Nenhuma amostra foi excluída ou repetida: n=30 por versão, todos os valores de carga antes da preparação, antes do replay e após o replay entre **5,26 e 7,56**. A tentativa anterior de validar o setup encerrou no gate com carga 33,04, antes de coletar qualquer amostra.

Mesma célula e mesmas sondas de navegador do laboratório #516: build de produção, CPU 1×, RTT acrescentado 0, 50 mensagens + 100 perdidas, API e domínio reais, Postgres e Valkey próprios em 5440/6387. Um runner específico monta o app HTTP real, sem agent ou Run Worker, e serve os dois builds com gzip sobre a mesma API. Cada amostra usa uma Room e um contexto novos; a preparação grava pelo caso de uso real. Fecha o EventSource nativo, grava 100 mensagens, chama onerror e mede do próximo ready ao requestAnimationFrame depois de LAB150 entrar no DOM. Todas receberam 100 room.event e verificaram ready com lastSeq 150. Viewport 1440×900 e afinidade idêntica 8–11. A base f0bef6cf foi carregada por transformações no build, sem alterar fontes do worktree.

Ordem intercalada em pares AB/BA, invertida a cada par (A=base, B=PR). Percentis por posto mais próximo, como no laboratório: p50 é a 15ª observação e p95 a 29ª. Não se misturam passadas nem afinidades.

| Versão | n | p50 (ms) | p95 (ms) | Loadavg 1 min antes/durante/depois |
| --- | ---: | ---: | ---: | --- |
| Base f0bef6cf | 30 | 25,1 | 33,8 | 5,26–7,56 |
| PR com as correções desta rodada | 30 | 23,9 | 32,0 | 5,26–7,56 |

Não houve piora observada nos dois percentis; o PR ficou abaixo dos 30 ms. A mediana das diferenças pareadas PR−base é −1,5 ms, com intervalo bootstrap de 95% [−2,7; +0,3] ms (20.000 reamostragens dos 30 pares, seed 465577, percentis por posto mais próximo). O intervalo inclui zero: não demonstra uma melhora significativa nem prova equivalência. Os números e a incerteza ficam para o aceite do orquestrador. Não introduzi outra otimização do algoritmo diante dessa comparação.

Amostras completas, em milissegundos. Carga é o mínimo–máximo das três leituras da própria amostra, sempre abaixo de 8:

| Par | Ordem | Base (ms) | PR (ms) | Carga base | Carga PR |
| --- | --- | ---: | ---: | --- | --- |
| 1 | AB | 20,9 | 22,2 | 7,56–7,56 | 7,20–7,56 |
| 2 | BA | 21,8 | 23,6 | 7,20–7,20 | 7,20–7,20 |
| 3 | AB | 21,9 | 19,2 | 7,02–7,20 | 7,02–7,02 |
| 4 | BA | 19,5 | 25,3 | 6,78–7,02 | 7,02–7,02 |
| 5 | AB | 25,1 | 25,7 | 6,78–6,78 | 6,78–6,78 |
| 6 | BA | 23,0 | 26,2 | 6,39–6,39 | 6,39–6,78 |
| 7 | AB | 28,4 | 19,5 | 6,39–6,39 | 5,96–6,39 |
| 8 | BA | 32,1 | 18,7 | 5,96–5,96 | 5,96–5,96 |
| 9 | AB | 21,6 | 17,9 | 5,48–5,96 | 5,48–5,48 |
| 10 | BA | 20,1 | 17,5 | 5,45–5,48 | 5,48–5,48 |
| 11 | AB | 20,2 | 20,9 | 5,45–5,45 | 5,45–5,45 |
| 12 | BA | 24,4 | 34,0 | 5,41–5,41 | 5,41–5,45 |
| 13 | AB | 26,6 | 32,0 | 5,41–5,41 | 5,41–5,46 |
| 14 | BA | 28,2 | 23,9 | 5,26–5,46 | 5,46–5,46 |
| 15 | AB | 28,8 | 29,1 | 5,26–5,26 | 5,26–5,26 |
| 16 | BA | 40,4 | 23,4 | 6,36–6,36 | 5,26–6,36 |
| 17 | AB | 24,3 | 22,2 | 6,17–6,36 | 6,17–6,17 |
| 18 | BA | 33,8 | 24,1 | 6,00–6,17 | 6,17–6,17 |
| 19 | AB | 26,7 | 24,3 | 6,00–6,00 | 5,76–6,00 |
| 20 | BA | 22,3 | 21,7 | 5,76–5,76 | 5,76–5,76 |
| 21 | AB | 21,8 | 21,9 | 5,76–5,94 | 5,94–5,94 |
| 22 | BA | 24,2 | 24,1 | 6,02–6,02 | 5,94–6,02 |
| 23 | AB | 28,6 | 23,4 | 6,02–6,10 | 6,10–6,10 |
| 24 | BA | 25,1 | 25,7 | 6,25–6,25 | 6,10–6,25 |
| 25 | AB | 24,5 | 23,0 | 6,25–6,25 | 6,25–6,79 |
| 26 | BA | 25,9 | 25,3 | 6,79–7,37 | 6,79–6,79 |
| 27 | AB | 25,2 | 28,8 | 7,37–7,37 | 7,37–7,37 |
| 28 | BA | 31,1 | 25,8 | 7,18–7,18 | 7,18–7,37 |
| 29 | AB | 31,6 | 27,7 | 6,77–7,18 | 6,77–6,77 |
| 30 | BA | 26,2 | 24,5 | 6,77–6,78 | 6,77–6,77 |


### CI local e revisão

Actions suspenso por cobrança desde 16/10/2026. Executados em primeiro plano até o fim:

| Comando | Exit | Resultado |
| --- | --- | --- |
| `bun install --frozen-lockfile` | 0 | 846 installs / 1029 packages; sem mudanças |
| `bun audit --prod --audit-level=high` | 0 | 497 packages; nenhuma vulnerabilidade no nível high ou superior; 4 abaixo do filtro |
| `bun run verify` | 0 | 507 testes de scripts + 3827 dos pacotes = 4334; web 1108; tipos, builds e bundle passaram |
| `bun run arch:validate` | 0 | Valid (5 files) |
| `./scripts/smoke-images.sh` | 0 | As seis imagens iniciam apenas com variáveis de ambiente; limpeza concluída |
| `bun run check:pr <arquivo>` | 0 | Branch, descrição, proteção dos testes, dependências e commits válidos |

A rodada 1 de Claude, conforme o pedido do orquestrador, confirmou o algoritmo e bloqueou o replay leve. Os três achados não bloqueantes foram corrigidos e mutados acima. `gh-axi pr view 577 --comments --reviews --full` e a API de comentários retornaram listas vazias nesta sessão; esse registro da rodada vem do pedido, sem inventar um comentário ou aprovação no GitHub. Nenhuma nova revisão foi solicitada.

Limpeza: check independente dos manifests retornou livePids=[], remainingDatabases=[], listeningAddresses=[] e temporalListening=[]; os dois bancos temporários foram apagados. Todos os navegadores e servidores de medição foram aguardados no fechamento. Os quatro builds temporários foram removidos; sondas e aliases existiram só nas transformações do build e não nas fontes. O smoke removeu seus containers, rede e tags. A infraestrutura própria agora foi removida somente do projeto agora-wt-465 (Postgres, Valkey, Qdrant e S3, com seus volumes). Infraestrutura de outros worktrees não foi alterada. Ficam worktree/branch, builds ignorados do verify e evidências locais em /tmp/tmp.MgeHOEezcs (amostras, perfis, logs, runner e hashes), para conferência. Nenhum agente auxiliar foi aberto.

## Histórico de 28/10/2026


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
