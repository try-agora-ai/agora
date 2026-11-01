# ADR-0085: A leitura das raízes do Notion roda numa task queue e num worker próprios, fora da fila dos syncs

Status: proposta
Data: 2026-11-01
Origem: #571; decisão do orquestrador em 2026-11-01 ("é defeito real de produto: a pessoa espera minutos pelo diálogo"). Emenda o ADR-0049 e a #318, que puseram a leitura das raízes na task queue `connectors`.

## Contexto

Desde a #318, as raízes do Notion são lidas em segundo plano, por um workflow próprio, e o diálogo "Choose what to sync from Notion" só abre quando a primeira leitura termina. Esse workflow rodava na task queue `connectors`, a mesma dos syncs, cujo worker roda `CONNECTORS_SYNC_CONCURRENCY` activities ao mesmo tempo (2, por padrão). As activities dos syncs (lotes, ciclos, varreduras) de todos os workspaces ocupam esses lugares, e cada varredura pede uma nova leitura das raízes. A leitura que uma pessoa espera ficava na fila atrás delas: o diálogo levava o tempo dos syncs dos outros, minutos sob carga. O teste "the roots are read while the syncs of other connectors take every slot of their worker" prova isso: com os ciclos de dois conectores segurados, a leitura de um terceiro não começa.

## Decisão

- O workflow `notionRootsWorkflow` passa a ser iniciado na task queue `connectors-roots` (`ROOTS_TASK_QUEUE`).
- Os Connectors sobem um terceiro worker, `createRootsWorker`, só com as activities da leitura, na mesma conexão com o Temporal dos outros dois. A concorrência dele é `CONNECTORS_ROOTS_CONCURRENCY` (2, por padrão; não precisa de configuração no staging), e o cache de workflows dele fica em 20, porque uma leitura dura segundos.
- O worker dos syncs continua registrando as activities da leitura, para uma leitura iniciada na fila `connectors` antes desta mudança terminar onde começou.

## Alternativas rejeitadas

- **Subir `CONNECTORS_SYNC_CONCURRENCY`:** só adia a fome; com mais workspaces, os syncs voltam a tomar todos os lugares.
- **Prioridade de tarefas do Temporal:** depende de um recurso do servidor que o Temporal Cloud e o servidor de testes não garantem para nós hoje.
- **Ler as raízes na própria requisição, como antes da #318:** a busca do Notion leva uma chamada por cem páginas e estourava o tempo da API.
- **Dar mais tempo à jornada do e2e:** a pessoa real esperaria do mesmo jeito.

## Consequências

- Mais fácil: o diálogo abre no tempo da leitura, não no tempo dos syncs dos outros workspaces.
- Mais difícil: um worker a mais por réplica dos Connectors, com os seus pollers (long-polls a mais na mesma conexão gRPC) e um cache de workflows pequeno; nenhuma conexão nova com o Temporal.
- Proibido: iniciar a leitura das raízes na task queue `connectors`.

## Como é conferido

`apps/connectors/src/http/notion.int.test.ts`, "the roots are read while the syncs of other connectors take every slot of their worker": falha sem o worker próprio e passa com ele. As jornadas que conectam o Notion no e2e passam em rodadas seguidas.

## Quando rever

Se a leitura das raízes passar a disputar lugar com outro trabalho na fila nova, ou se o Temporal oferecer prioridade de tarefas que o staging e os testes usem.

## Em linguagem simples

Quando alguém conecta o Notion, o Ágora lê a lista de páginas para a pessoa escolher o que sincronizar. Essa leitura esperava na mesma fila das sincronizações de todos os workspaces, e a tela podia levar minutos para abrir. Agora ela tem a sua própria fila, e a tela abre assim que a lista é lida.
