# Medir a web

`bun run measure:web` é a régua da web do épico #449, originada na #456. Roda o build de produção da branch atual, numa porta livre de `127.0.0.1`, em Chromium do Playwright, sem API real, banco ou Valkey. Só o transporte HTTP e o EventSource são simulados: a aplicação e seu cliente realtime são reais. As identidades e Rooms são as fixtures dos testes de tela, extraídas para `apps/web/src/testing/web-fixtures.ts` para não carregar Testing Library no roteiro.

```bash
bun run measure:web                          # cinco amostras por perfil, gzip
bun run measure:web --profile mobile          # só mobile
bun run measure:web --profile desktop --plain # sem compressão, como a auditoria de 25/10
```

Precisa de Linux com `/proc`, `taskset` e `nproc`, Node 24, `bun install` e `bunx playwright install chromium`. Não instala dependências nem sobe infraestrutura. O processo usa até metade dos CPUs disponíveis, como `experiments/latency-lab`, com passadas sequenciais e prazo de cinco minutos por perfil. O build, os perfis e os artifacts do Chromium ficam sob a mesma raiz criada por `mktemp`, e as abas são descartáveis; `SIGINT`, `SIGTERM`, erro e fim normal passam pela mesma limpeza. `SIGKILL`, que não permite executar handlers, não oferece essa garantia.

## Método

A saída registra o commit, Node, Chromium, afinidade de CPU e compressão, imprime a mediana de cinco execuções e as observações individuais. Não repete uma amostra que falhou e não imprime uma mediana parcial. Cada abertura usa contexto novo, cache desabilitado e Service Workers bloqueados. Rode sem outra carga pesada; compare duas rodadas do mesmo commit e método antes de atribuir diferenças ao código. Tamanhos de JS são bytes decimais.

| Perfil | Viewport | RTT | Banda de download e upload | CPU |
| --- | --- | --- | --- | --- |
| Mobile | 390 × 844 | 150 ms | 1,6 Mbps | 4× mais lenta |
| Desktop | 1440 × 900 | 40 ms | 10 Mbps | sem limite |

O CDP controla a rede das assets e a CPU. Como `page.route` contorna a simulação de rede do CDP, cada resposta da API falsa espera o RTT explicitamente, uma única vez. Não há custo de banco nem de servidor real. A compressão gzip de nível 6 reproduz a comparação da auditoria; o servidor é estático em Node, não o nginx da imagem. `--plain` muda só a compressão. TLS, jitter, perda de pacotes e cache de uma segunda visita ficam fora.

A Room tem 500 mensagens determinísticas, uma em cada três de agent, com título, lista, link, ênfase e bloco de código em Markdown. Abre com as 50 últimas; nove rolagens até o topo carregam o restante, 50 por página. Antes das medidas de interação, o roteiro confere os 500 artigos no DOM e falha se a carga estiver incompleta. A janela de horário é fixa. Chamada sem roteiro aborta e faz a execução falhar; o servidor estático também recusa `/api/`, sem proxy de fallback.

| Linha | O que se mede |
| --- | --- |
| LCP da entrada e da Room | `PerformanceObserver`, até as imagens/fontes da entrada ou a última mensagem da página inicial e dois `requestAnimationFrame` |
| CLS da entrada e da Room | Maior janela de shifts sem interação recente: até 5 s, separada por intervalo de 1 s. A entrada mede a abertura. A Room registra três linhas independentes: abertura, nove páginas antigas e evento de digitação. Cada fronteira drena os registros pendentes do observer e reinicia a janela; os valores não são diferenças do máximo acumulado |
| INP de Members | Duração máxima de Event Timing da única interação que abre o painel com 500 mensagens; resolução de 8 ms, piso reportado de 16 ms quando não há evento acima desse limiar. É medida de laboratório dessa interação, não INP de campo da sessão inteira |
| Script de presença e digitação | Diferença de `Performance.getMetrics.ScriptDuration` entre um evento e dois frames depois, com as 500 mensagens carregadas |
| Páginas antigas 1 a 9 | Rolagem que dispara a página até 50 artigos novos no DOM e dois frames depois; inclui o RTT da API |
| Rajada e `POST /read` | Após derrubar a conexão e receber `ready` na substituta, envia 100 eventos, um por task do navegador, até a mensagem 600 e dois frames depois; a contagem de reads inclui mais 2,5 s para debounce, fora da duração da rajada |
| Abrir pela barra | Clique na Room na sidebar até cabeçalho, última mensagem e dois frames; CPU 1× e 150 ms por ida, nos dois viewports. Em mobile, abrir a sidebar precede o relógio |
| Abrir pelo link | Navegação fria até a última mensagem e dois frames, CPU 1× e 150 ms por ida; inclui assets e API |
| Entry image on Room link | kB da `agora-landscape` (soma do corpo codificado das resources) baixados na mesma abertura pelo link; meta 0, porque só a entrada e o convite pedem a imagem (#679) |
| JS da entrada | Soma das resources `.js` realmente baixadas para a entrada, sem compressão e gzip; a coluna de transferência mostra o corpo codificado recebido. O gzip é calculado também em `--plain` |
| Maior chunk | Maior arquivo `.js` minificado de todo o build, com a meta de 500 KB; o maior gzip é referência adicional |
| Foco / axe | A tabela aponta para o e2e; não são medidas de performance e não são executados neste roteiro (#554) |

A presença e a digitação são medidas antes de abrir Members: assim, o clique no painel não provoca a exclusão de shifts da digitação pelo filtro de interação recente do CLS. A fase de digitação começa imediatamente antes de emitir o evento remoto e termina dois frames depois. O deslocamento para o fim da conversa e a presença precedem essa fase.

As metas são as do épico #449. As linhas adicionais desktop ou sem CPU limitada servem como referência quando o épico só define a meta mobile/CPU 4×. O roteiro informa valores, sem falhar por exceder uma meta: a trava permanente do bundle é outra issue (#458).

## Conferir a limpeza

`node scripts/measure-web-cleanup.mjs` executa o comando real, uma vez para SIGINT e outra para SIGTERM, assim que o servidor e o navegador existem e começa a primeira amostra. As asserções conferem o código de saída, os PIDs filhos, a porta e a remoção do build temporário. Depende de Chromium e fica fora do `verify`; o teste rápido do servidor, da mediana, da tabela e das fixtures entra no `test:scripts`. Se uma mutação deixar recurso para trás, o próprio check encerra apenas os PIDs que registrou e remove apenas o diretório que o `mktemp` daquela execução devolveu.

`taskset -c 0-7 node scripts/measure-web-browser-check.mjs` confere a regressão em uma máquina de 16 CPUs (ajuste a afinidade para no máximo metade dos CPUs disponíveis). Também fica fora do `verify`: usa o build de produção e Chromium reais, insere blocos de 250 px na paginação e na digitação e afirma que cada CLS aparece na sua fase. Confere ainda 500 artigos ao abrir Members e executa a mutação `n <= 0`, que deve recusar a carga de apenas 50 mensagens antes de medir interações. Os números injetados são uma amostra de reprodução, não cinco amostras de performance.

## Comparar antes e depois

Execute o mesmo comando, perfil e compressão nos commits antes e depois. Cole as tabelas, os commits e as condições de CPU na descrição do pull request. A auditoria de 25/10 usou `2bab3fd7`, um bundle monolítico e servidor sem gzip. A `development` posterior já recebeu compressão (#454), build de produção (#455) e code splitting (#457), entre outras correções: a tabela histórica não é uma asserção válida de ±30% para essa base. Não altere as fixtures ou a definição do relógio para aproximar o número antigo. Conteúdo, CPU, carga e evolução do Chromium também limitam a comparação absoluta; repita duas vezes para conferir a estabilidade de ±15% pedida na #456.

A revisão independente da rodada 1 do PR #568 encontrou 31 de 46 medianas dentro de ±15% entre duas execuções completas na máquina compartilhada. A repetibilidade continua parcial: a confirmação exige uma rodada com a máquina calma, cujo momento será decidido pelo orquestrador. As três fases de CLS da Room substituem a antiga linha única, por isso a comparação deve usar o mesmo roteiro atualizado nas duas rodadas.
