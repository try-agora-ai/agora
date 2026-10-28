# Laboratório de latência da colaboração

Mede quanto tempo a colaboração leva com 1, 5, 20 e 50 pessoas na mesma Room, com e sem 100 ms de ida e volta. É a régua das issues de latência do épico #449: cada uma cita uma célula desta matriz no critério de aceite e mede antes e depois com este comando. Veio do laboratório de 2026-10-26 (`plans/research/latency-lab/` do orquestrador, base `development` em `117ef772`); os microbenchmarks de estratégia de lá (fan-out sintético, Temporal eager, HTTP/2, lote na web) ficaram fora: já deram o número que as issues citam e não medem a aplicação.

Valem as regras de [`experiments/AGENTS.md`](../AGENTS.md). Nenhum arquivo de `apps/`, `packages/` ou `rust/` muda para medir.

## Rodar

Precisa de Linux com `/proc` e `/usr/bin/taskset` (util-linux), do Node.js 24, do `bun install` feito, do Chromium do Playwright e do Postgres e do Valkey deste checkout de pé (`TEST_DATABASE_ADMIN_URL` e `TEST_REDIS_URL` do `.env`, só em `localhost`). O laboratório não sobe nem derruba essa infraestrutura: não rode `infra:down` por causa dele.

```bash
bun run lab:latency                                   # a matriz inteira, n = 20 por célula
bun run lab:latency --people 50 --rtt 100             # só a célula 50 pessoas, 100 ms
bun run lab:latency --people 1,50 --rtt 100 --steps message,agent
bun run lab:latency report results/<a> results/<b>    # um relatório de várias rodadas
```

| Opção | Padrão | O que faz |
| --- | --- | --- |
| `--people` | `1,5,20,50` | Pessoas distintas na Room, uma aba cada |
| `--rtt` | `0,100` | Ida e volta somada pelo proxy, em ms |
| `--steps` | todas | `message`, `typing`, `reconnect`, `optimistic`, `agent`, `opening` e `planned-close` |
| `--samples` | `20` | Amostras por célula; abaixo de 20 é fumaça, e o relatório recusa a célula |
| `--lifetime-ms` | `3000` | Tempo de vida do stream, só na passada de `planned-close` |
| `--output` | `results/<data>` | Pasta nova da rodada; uma pasta que já existe é recusada |

O comando usa metade dos CPUs que o processo recebeu (pela afinidade, herdada por Node, Chromium e Temporal) e roda as passadas em série. A matriz inteira leva perto de 15 minutos; numa máquina dividida com outros agentes, rode uma célula por vez (cada uma fica abaixo de 5 minutos) e junte com `report`. A rodada escreve em `results/` (ignorado pelo Git):

- `run.json`: commit, branch, se `apps/`, `packages/`, `e2e/` ou `tests/` tinham mudança fora do commit, host, CPUs, Node e as opções;
- uma pasta por passada (`cycle` e `planned-close`), com `baseline.jsonl` (marcas do navegador), `probe.jsonl` (sondas da API), `spans.json` (só os spans que o relatório lê), `network.jsonl` (controle do proxy), `resources.jsonl` e, se a amostragem terminou, `complete.json`;
- `cleanup-check.json` e `REPORT.md`.

## Medir antes e depois de uma issue

1. Em `development`, antes da mudança, com a máquina sem outra carga pesada (`uptime`): `bun run lab:latency --people <N> --rtt <RTT> --steps <etapas do critério> --output experiments/latency-lab/results/<issue>-antes`.
2. Na branch da issue, o mesmo comando com `--output …/<issue>-depois`.
3. `bun run lab:latency report …/<issue>-antes --to <arquivo>` e o mesmo para o depois. Na descrição do pull request vão as duas tabelas da célula do critério, o commit e os CPUs de cada `run.json` e o comprovante de limpeza.
4. Compare o p50 e o p95 da mesma célula. A tabela "Comparação com a base de 26/10" mostra a distância da base citada na #516; numa máquina carregada, todos os trechos sobem juntos e a rodada não serve para comparar: meça de novo.

## O que cada etapa mede

Cada amostra roda as etapas pedidas nesta ordem, sempre com uma pessoa enviando e as outras recebendo (não são 50 escritores ao mesmo tempo):

- `message`: o POST da mensagem até o frame do destinatário mais lento, com o commit, a publicação no Valkey e o SSE no meio; e as **consultas ao Postgres por mensagem entregue**, por instância e por stream.
- `typing`: o POST de "digitando" até o SSE de outra pessoa (com uma pessoa só, ninguém recebe).
- `reconnect`: fecha o EventSource real e chama o erro do cliente; mede até o `ready` (com o 1 s de espera do cliente) e até o frame do evento perdido.
- `optimistic`: Enter no compositor até a bolha pendente e até a confirmação HTTP.
- `agent`: a menção até o workflow, o primeiro task, a chamada ao modelo falso (sem espera), o **primeiro sinal do agent** e o texto da resposta no frame.
- `opening`: recarrega a página com o cache HTTP desligado, até a conversa e o compositor no frame.
- `planned-close`: passada própria, com o tempo de vida do stream encurtado na API do laboratório; mede do **aviso de fechamento planejado** no servidor ao `ready` da conexão nova.

### Trechos do run (#520)

O relatório conserva `run.commit_to_signal` (commit antes da publicação até a resposta de `signalWithStart`) separado de `run.schedule_to_child` (seleção pela agenda até o filho iniciado). A espera por lugar segue em `agora.schedule.wait`. A medida `agent: commit → filho iniciado` usa a sonda do commit e o instante de criação do filho no histórico do Temporal, inclusive nas rodadas anteriores à #520. Os dois trechos podem se sobrepor. `run.task_to_working`, `run.task_to_model` e `run.last_token_to_post` separam a execução; os atributos numéricos do span `chat` dão o TTFT e o tempo até o último delta, em ms no relatório. O modelo continua sendo o provedor falso de rede, pelo adaptador real: não se mede a latência do serviço comercial. Rodadas anteriores sem esses spans continuam legíveis.

### As três medidas da #516

- **Consultas por mensagem entregue.** A sonda de `api.mjs` guarda, de cada comando ao Postgres, só o tipo (`SELECT`, `BEGIN`…), a conexão e o trace: nem SQL, nem parâmetros. As leituras de entrega rodam no callback do assinante do Valkey e levam o trace dele, não o do POST; contam-se os comandos desse trace da publicação até 250 ms depois do último frame, o bastante para a última leitura vazia de cada stream. Um POST /read ou um heartbeat tem trace próprio e fica de fora. Na base, cada stream faz duas transações por mensagem (a página com o evento e a página vazia que confirma o fim), 8 comandos.
- **Fechamento planejado → ready.** O log `realtime stream rotating` com motivo `lifetime` dá o instante do aviso no servidor (#519); em versões anteriores, usa-se `realtime stream closed` com motivo `lifetime`; o `requestId` do mesmo log liga o stream à pessoa, pelo `room subscription started`. Conta-se até o primeiro `ready` da conexão nova na aba da última pessoa. O tempo de vida curto só existe na entrada `api.mjs`, que monta o app real com `realtime.maxStreamMs`.
- **Menção → primeiro sinal do agent.** O frame em que a linha de escrita (`role="status"`, `Agents working`) aparece na aba da última pessoa. O rótulo junto à menção ainda não existe (#392); quando existir, o seletor dele entra em `browser-probe.mjs`. Se a resposta chegar antes da linha, conta a resposta, e o relatório diz em quantas amostras.

## Como o relatório decide

- Percentis por posto mais próximo: com n = 20, o p95 é a 19ª observação e o p99, o máximo. Não se somam percentis de trechos.
- Uma célula com menos de 20 observações é recusada e listada, assim como uma duração com observação abaixo de zero, sem tolerância. A diferença assinada “otimismo atual: vantagem sobre aguardar HTTP” pode ser negativa; as demais medidas são durações: é um trecho entre relógios de dois processos (o histórico do Temporal usa o relógio de parede; navegador, API e laboratório usam `performance.timeOrigin + performance.now()`) que discordaram, nunca uma ordem real.
- Uma passada sem `complete.json`, ou com `failure.jsonl`, foi interrompida e fica fora; o relatório diz qual. Uma amostra que falha não é repetida: encerra a passada.
- A mesma célula e etapa em duas rodadas do mesmo relatório é erro: escolha uma rodada.

## Limites

- A pilha é a do e2e, reduzida: API, domínio, web (build de produção) e Run Worker reais, Temporal local em memória, Postgres e Valkey do checkout. Sem Collections, não há Core, Qdrant, cofre nem Connectors: busca e RAG não são medidos.
- O modelo é o `FakeModel` do e2e, sem espera. O proxy soma metade do RTT em cada sentido, também em cada chunk do SSE; não modela banda, perda, jitter nem TLS. Não extrapole para rede móvel nem para Temporal Cloud.
- As abas em segundo plano rodam sem throttling de timers, para 50 caberem no host. Não há CPU de celular.
- Frame é o `requestAnimationFrame` depois da inclusão no DOM, não a pintura física. COMMIT é o retorno do driver.
- As sondas não guardam conteúdo de mensagem, cookies nem prompts; os tokens `LAB<n>` das mensagens são sintéticos.

## Limpeza

Os handlers de sinal são instalados antes do primeiro recurso. Cada aquisição registra imediatamente sua limpeza e seu identificador em `resources.jsonl`; uma aquisição assíncrona em andamento termina antes da limpeza, mesmo que o sinal chegue no meio dela. Cada passada fecha navegador, proxies, modelo e receptor, encerra pelos PIDs os processos que criou, desliga o Temporal, apaga só o banco que criou e o build e o cache que gravou. `SIGINT`, `SIGTERM` ou um arquivo `STOP` na pasta da passada disparam a mesma limpeza. No fim, `check-cleanup.mjs` consulta o Postgres, testa as portas e verifica os PIDs e grupos de processos registrados na aquisição, sem confiar em flags de sucesso da limpeza; assim confere que nenhum PID da rodada vive, que os bancos dela não existem e que o Temporal dela não responde, e que o Postgres e o Valkey do checkout continuam de pé; ele não encerra nem apaga nada. Não use `pkill`, `killall` nem remoção global no Docker.

## Investigações específicas

- [Replay de 100 eventos da #465](replay-burst-465.md): passadas alternadas, tentativas rejeitadas e separação do pipeline do log e do custo da conversa.
