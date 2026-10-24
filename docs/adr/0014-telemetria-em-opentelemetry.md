# ADR-0014: A telemetria é emitida em OpenTelemetry, vai para uma só ferramenta no início e nunca leva o texto das mensagens

Status: aceita
Data: 2026-10-11
Origem: decisão do fundador sobre padrões de engenharia. A investigação técnica é da issue #8.

## Contexto

Um pedido a um agent atravessa a API, o Temporal, o worker e o provedor de modelos. Para investigar um problema é preciso enxergar esse caminho inteiro. Ao mesmo tempo, o que as pessoas escrevem nas Rooms é o dado mais sensível do produto, e ferramentas de monitoramento são operadas por terceiros. A hospedagem ainda não foi escolhida.

## Decisão

- O código emite logs, traces e métricas no padrão OpenTelemetry. Trocar de ferramenta não muda o código.
- No início há uma só ferramenta de monitoramento, escolhida junto com a hospedagem.
- A telemetria leva só o básico: duração, custo, modelo, número de passos, resultado e identificadores.
- Nunca vão para log, trace, métrica ou mensagem de erro: o texto das mensagens das Rooms, prompts e respostas de modelo, conteúdo de documentos, argumentos e resultados de Tools, segredos e dados pessoais (nome, email, IP).
- Os nomes de campo seguem as convenções do OpenTelemetry; o que é do Ágora leva o prefixo `agora.`.
- O registro das conversas é o log da Room, no nosso banco. O custo por run vem da tabela de runs, não da telemetria.

## Alternativas rejeitadas

- **Guardar o texto das conversas na ferramenta de monitoramento:** facilitaria a investigação, mas espalha o dado mais sensível por um terceiro. Rejeitado pelo fundador.
- **Uma ferramenta geral mais uma específica para IA:** dois fornecedores e dois lugares para olhar; sem o texto, a específica perde a maior parte do valor.
- **SDK próprio de um fornecedor:** prende o código a ele.
- **Hospedar a ferramenta por conta própria:** operação demais para o tamanho do time.

## Consequências

- Investigar um problema de conteúdo exige ir ao log da Room, com a permissão devida, a partir dos ids que a telemetria traz.
- A instrumentação automática de SDKs de modelo precisa ser conferida antes de ligar: várias gravam prompts e respostas por padrão.
- As convenções do OpenTelemetry para IA generativa ainda mudam de nome entre versões; esses nomes ficam isolados num único módulo.
- Rótulos de métrica são de baixa cardinalidade: nunca id de Room, de workspace ou de pessoa.

## Como é conferido

- **Implementado na API pela #173 (ADR-0033):** a ferramenta é o Grafana Cloud. `packages/telemetry` é o único pacote que importa o OpenTelemetry; `names.ts` é o módulo único de nomes e de campos permitidos, e `safe-span-exporter.ts` aplica a lista a nomes, atributos, eventos e status antes da exportação. `apps/api/src/telemetry.int.test.ts` prova, com palavras-canário, que nenhum span nem log exportado leva texto de mensagem, nome, email ou IP. O worker do Temporal e os spans de modelo (`gen_ai.*`) entram com a #18.
- A API escreve uma linha JSON por requisição na saída padrão, com id de requisição, método, padrão da rota (ou `unmatched` sem rota), status, duração, `trace_id` e `span_id`, sem query string e sem corpo (`apps/api/src/http/middlewares/request-context.ts`, testado em `apps/api/src/http/observability.int.test.ts`). Os nomes desses campos ainda não seguem as convenções do OpenTelemetry; os do span seguem.
- **O proxy da web (#321).** O nginx da imagem `web` recebe os callbacks OAuth do login e das Connections antes da API, então a regra vale também para os logs dele. O formato herdado da imagem gravava a linha da requisição com a query (o `code` e o `state`), o Referer, o usuário do `Authorization: Basic` e o IP; e toda linha de erro sobre uma requisição, como a de API fora do ar, repete a requisição e o Referer, sem configuração que os retire. `apps/web/nginx.conf.template` troca o log de acesso por uma linha JSON com o caminho sem query, método, status, duração, a resposta e o endereço do upstream, o `request_id` do nginx e o `x-request-id` da API (que leva à linha dela), e escreve no stderr os erros de nível `crit` ou acima (um diretório temporário sem permissão, por exemplo), em todas as rotas; a falha de conexão com a API, abaixo disso, aparece na linha de acesso, com status 502 ou 504 e o `upstream_status`. Como toda linha de erro sobre uma requisição leva, depois da mensagem do nginx, o IP do cliente, o servidor, a requisição com a query, o Host e o Referer, sempre a partir de `, client: ` e sem configuração que os retire, o `error_log` vai por syslog a uma porta UDP local, e o erro bruto nunca toca o disco: um único `socat`, instalado na imagem, recebe todos os datagramas e os entrega, um por linha e em hexadecimal, por um pipe nomeado a `apps/web/error-log-filter.sh`, um único `awk` que corta cada um e escreve no stderr só a mensagem do nginx. UDP, e não um FIFO nem um arquivo, porque o envio não espera o leitor: com um FIFO, um filtro lento ou parado travava todos os workers do nginx; com um arquivo, a linha bruta ficava gravada no container, com o `code`, o `state`, o Referer e o IP, e o tamanho dependia do leitor. O preço é que um leitor lento ou parado perde erros: eles esperam só no buffer do socket, que o kernel limita. Com o stderr parado, o filtro espera, o `socat` também, e os erros esperam no buffer do socket, e não num processo por erro: são dois processos, quantos forem os erros. `apps/web/entrypoint.sh` roda o leitor e o nginx lado a lado, repassa ao nginx os sinais do Docker e encerra o container com erro se o nginx, o `socat` ou o filtro morrer, para quem o roda reiniciá-lo. `scripts/smoke-images.sh` prova na imagem de produção, com canários no `code`, no `state`, no Referer e no `Authorization` (Bearer e Basic), que nada disso chega ao stdout nem ao stderr do container, com o callback aceito (302 de uma API simulada), recusado, com a API fora do ar e com o erro de permissão dentro do nginx; que esse mesmo erro chega ao stderr em todas as rotas, terminando na mensagem do nginx, sem `client:`, `server:`, `request:`, `host:` nem `referrer:`; que nenhum arquivo do container guarda um canário e nenhum arquivo é escrito enquanto ele responde e falha, nem com o leitor pausado; que, com o leitor pausado, o proxy continua servindo e, retomado, volta a receber; que, com o stderr parado, 800 erros não aumentam o número de processos do container, o proxy continua servindo e, liberado o stderr, os erros voltam a chegar; que o HUP recarrega o nginx; e que o container sai com erro quando o leitor, o filtro ou o nginx morre.
- A #40 aplica uma lista permitida aos erros: classe, código curto e quadros da pilha sem a mensagem da exceção. Só `NODE_ENV=development` com `LOG_ERROR_STACK_FULL=true` explícito permite a pilha completa para depuração local. `apps/api/src/http/error-logging.int.test.ts` injeta uma palavra-canário em erros, parâmetros de rota e falhas reais do Postgres e verifica todas as linhas, sem diferenciar maiúsculas; `packages/domain/src/platform/logger.int.test.ts` cobre os SQLSTATE pelo Drizzle, e `logger.unit.test.ts` cobre a lista permitida e a pilha.
- Falta: a investigação da issue #8 e a lista fechada para todos os campos do logger (#22). Ainda não há mensagens de Room no produto; os testes atuais injetam o canário nas rotas de teste e nos erros.

## Quando rever

Quando a hospedagem for escolhida (define a ferramenta), quando as convenções de IA generativa do OpenTelemetry forem publicadas como estáveis, ou se um workspace pedir, com autorização explícita, a guarda de conteúdo para investigação.

## Em linguagem simples

Para acompanhar a saúde do sistema, guardamos só números: quanto demorou, quanto custou, qual modelo foi usado, se deu certo. O texto das conversas nunca sai do nosso banco. Usamos um padrão aberto, de modo que trocar de ferramenta de monitoramento não exige reescrever nada, e começamos com uma só, para pagar e aprender uma só. O risco é investigar certos problemas ficar mais trabalhoso sem o texto; é o preço de não espalhar as conversas dos clientes.
