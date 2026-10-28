# ADR-0072: As activities curtas do começo do run são locais, e seus trechos até o modelo são medidos sem conteúdo

Status: proposta
Data: 2026-10-27
Origem: #520. Emenda as Consequências do ADR-0034 e a observabilidade do ADR-0038.

## Contexto

Antes do modelo, o run atravessava o matching do Temporal para `markRunWorking` e `beginGeneration`, embora os dois passos façam operações curtas no Postgres e no Valkey. A #520 pede reduzir esses saltos, preservando a agenda da Room, os gates e os históricos já gravados. O modelo e o post continuam remotos.

## Decisão

- `patched("local-run-start-520")` escolhe activities locais para `markRunWorking` e `beginGeneration`, com `startToCloseTimeout` de 10 s. Históricos sem o marcador mantêm as activities remotas e `generateReplyV2`. `runSettings` continua local; `beginRedoneGeneration`, o modelo e o post continuam remotos. Não se altera a agenda nem seus tetos (ADR-0066).
- A execução local pode ser repetida depois do commit, se o worker cair antes de registrar o marcador. A transição para `working` conserva a chave de idempotência do run no escritor único; G0 relê e grava a versão vigente das permissões. A geração continua revalidando o acesso de quem pediu, e o post conserva G4/G5 (ADR-0035, ADR-0056).
- Uma assinatura nova tem um nome novo: `generateReplyV3` recebe o instante do primeiro task e devolve, quando houve delta, o instante do último token. `generateReplyV2` não muda. O modelo continua com heartbeat e a mesma política de tentativas.
- A porta `AgentRuntime` observa somente `request`, `token` e `end`. O adaptador do pi emite `request` na chamada ao provedor; apenas deltas não vazios de texto, raciocínio ou argumentos de tool contam como token. Cabeçalhos e abertura de bloco não contam. O span agregado `chat <model>` leva `gen_ai.response.time_to_first_token` e `agora.gen_ai.time_to_last_token`, em segundos desde o primeiro request. No laço com tools, o segundo valor inclui os intervalos entre chamadas; sem token, os atributos não existem. Nenhum delta é transmitido ao navegador.
- Os spans `run.commit_to_signal`, `run.schedule_to_child`, `run.task_to_working`, `run.task_to_model` e `run.last_token_to_post` levam somente `agora.run.id`. O primeiro começa no retorno do commit, antes da publicação, e acaba quando `signalWithStart` responde; o segundo mede a seleção pela agenda até o filho iniciado (a espera na fila continua em `agora.schedule.wait`). Os seguintes partem do primeiro task do run; o último vai do último delta até o post concluído. Podem existir trechos sobrepostos: a resposta do sinal não é uma barreira para o início do filho.
- O domínio emite os instantes de lançamento no registro estruturado `run launch responded`; `exportLog` os traduz no span, no trace ativo, sem dependência nova no domínio. Esse trecho requer o logger em nível `info`, assim como as sondas de append existentes. Tempos de tokens usam o relógio monotônico do worker; os instantes entre processos usam epoch, incluindo o relógio determinístico do workflow.

## Alternativas rejeitadas

- **Eager Workflow Start:** o SDK instalado exclui a opção de `signalWithStart`; exige cliente e worker juntos e contornaria o desenho da agenda.
- **Tornar o modelo local:** é longo, precisa de heartbeat e pode ser cancelado; não é o caso de uso de uma activity local.
- **Retirar G0 ou guardar permissão em cache:** muda a garantia de acesso e não é necessário para eliminar o matching.
- **Trocar a assinatura de V2 ou retirar o caminho antigo:** quebra activities já agendadas e o replay.

## Consequências

O começo do run evita duas idas ao matching. Uma queda pode repetir os efeitos locais, por isso a idempotência permanece obrigatória. O histórico cresce com os marcadores locais e o patch, mas os tokens não entram nele: só o instante do último delta atravessa V3. Uma falha não retryable de activity local chega como `ApplicationFailure`, sem o invólucro `ActivityFailure`; a retirada da fila reconhece as duas formas.

## Como é conferido

- `local-start.wf.test.ts`: marcadores locais, modelo e post remotos; SIGKILL após cada commit local, com retomada, um evento `working` e uma mensagem.
- `agent-run.wf.test.ts`, `stop.wf.test.ts` e `permissions-gate.wf.test.ts`: acesso perdido antes da geração, retirada da fila e gates preservados.
- `replay.wf.test.ts`: todos os históricos anteriores e novos, com e sem interceptors.
- `telemetry.int.test.ts`: cinco trechos no mesmo trace, ids de run, TTFT do adaptador real contra provedor falso e canários ausentes na exportação bruta.
- `pi-agent-runtime.adapter.int.test.ts`, `trace-model-call.unit.test.ts` e `experiments/latency-lab/run-start.test.mjs`: sinais sem conteúdo, tempos exportados e relatório separado por run.

## Quando rever

Se esses passos passarem a exigir heartbeat, se as tentativas locais ocuparem o worker por tempo relevante, ou se o gargalo medido estiver na espera da agenda em vez do matching.

## Em linguagem simples

O agent começa a trabalhar com dois passos a menos de comunicação entre servidores. As conferências de acesso continuam. Se um servidor cair logo depois de gravar, o próximo repete a conferência sem duplicar a resposta. O monitoramento passa a mostrar onde está a espera e quando o provedor começou e terminou de enviar tokens, sem guardar o texto.
