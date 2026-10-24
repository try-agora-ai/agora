# ADR-0057: O Output Checker roda em sombra depois do post, atrás da porta `OutputChecker`, num modelo da OpenAI, e grava só o veredito no `audit_entry`

Status: proposta
Data: 2026-10-23
Origem: #302. Aplica as decisões P3, P4, E10 e E11 da #3 ("Decisões já tomadas (2026-10-23)"), os ADRs 0014 (nada de conteúdo em log ou telemetria), 0031 e 0045 (log de auditoria), 0034 a 0038 (run) e 0048 (fontes e citações).

## Contexto

O gate do épico 3 tem uma segunda camada, o Output Checker: um classificador externo que pergunta se a resposta afirma algo sem apoio nos trechos que o run recebeu. Ele pode segurar ou alertar, nunca liberar. Antes da avaliação em português não se sabe quanto ele acerta, então neste épico ele só observa (P3). O fornecedor é a OpenAI, que já recebe o conteúdo das Rooms (P4); o Jev (TypeSafe) vem depois, trocando só o adaptador. A resposta e as fontes ficam no histórico do workflow do run até o post (ADR-0035, ADR-0048).

## Decisão

- **Porta nossa.** `ports/output-checker.ts`: `OutputChecker.check({ reply, sources }, { signal }) → { verdict: "supported" | "unsupported", score }`, com `score` de 0 (nada tem apoio) a 1 (tudo tem). Falha é `OutputCheckerError`, cuja mensagem leva no máximo o status HTTP. Nenhum tipo de fornecedor aparece na porta. `FakeOutputChecker` (em `@agora/domain/testing`) responde o veredito escolhido pelo teste, demora (por tempo ou por uma promessa), falha e falha alto numa chamada fora do roteiro.
- **Adaptador OpenAI por HTTP.** `adapters/openai/openai-output-checker.ts` chama a Responses API (`POST /v1/responses`) com `fetch`, sem SDK e sem dependência nova: modelo de `OUTPUT_CHECKER_MODEL`, `store: false`, um prompt fixo que pede só o veredito e a pontuação e trata a resposta e os trechos como dados, e saída estruturada (`json_schema` estrito com `verdict` e `score`). Recusa do modelo, resposta fora do esquema ou pontuação fora de 0 a 1 são falha. Usa a mesma chave e o mesmo endereço do modelo dos agents (`OPENAI_API_KEY`, `OPENAI_BASE_URL`).
- **Desligado sem modelo.** Sem `OUTPUT_CHECKER_MODEL`, o worker não cria o checker, o workflow não agenda o passo e nada é gravado. O limite de cada chamada é `OUTPUT_CHECKER_TIMEOUT_MS` (padrão 8 s, no máximo 9 s), abaixo dos 10 s do passo, para a falha ser gravada antes de o Temporal desistir da tentativa.
- **Um passo depois do post, só com fontes.** No `agentRunWorkflow`, depois do `postReply`, quando o desfecho é `posted` e a resposta foi gerada com fontes, a activity `checkReply` roda com `startToCloseTimeout` de 10 s e uma tentativa a mais (`maximumAttempts: 2`). O post já entrou na Room quando ela começa: o run nunca espera o classificador. O workflow engole qualquer falha do passo (inclusive o cancelamento pedido depois do post) com uma linha de log com o id do run: o run termina como terminaria sem ele. Resposta sem fontes, parcial de run cancelado, run que não postou: nada é chamado.
- **Ids no passo, texto do histórico.** A activity recebe só o `RunRequest`. Ela lê a resposta e as fontes da entrada do `postReply` no histórico do próprio workflow (pelo cliente do worker), então o conteúdo não entra no histórico uma terceira vez. Ao classificador vão o texto como a Room o mostra (marcas apontando o número da citação) e o trecho (`snippet`) de cada fonte.
- **`patched("output-check-302")`.** O passo muda os comandos do histórico; um run aberto antes do deploy, ao repetir, termina no post como terminava. O marcador só é gravado quando o passo vai rodar, então o histórico de um run sem fontes ou com o checker desligado não muda.
- **Veredito no log de auditoria (E10).** `checkRunReply`, no módulo `runs`, mede a latência pelo relógio das dependências e grava, pelo repositório do módulo `rooms` (ADR-0031, ADR-0045), uma entrada `output_check.passed` (supported), `output_check.flagged` (unsupported) ou `output_check.failed`, com `reason` `timeout` (o sinal do limite disparou) ou `error`. A entrada leva `room_id`, `run_id`, `score` (só no veredito), `latency_ms` e, como ator, quem pediu o run. As colunas `run_id`, `score`, `latency_ms` e `reason` nascem anuláveis (migration `0026_output_check`), e a constraint por tipo diz o que cada tipo leva; as entradas de antes continuam válidas. Sem chave estrangeira para `run`, pelo mesmo motivo de `collection_id`: o módulo `runs` importa `rooms`.
- **Uma vez por run.** Um índice único parcial (`workspace_id`, `run_id`) nos tipos `output_check.*` e `ON CONFLICT DO NOTHING`: a activity repetida depois de gravar não escreve de novo. A falha só é gravada na última tentativa; na primeira, a activity pede outra.
- **O que nunca sai do processo, além da chamada ao classificador (ADR-0014).** O texto da resposta e dos trechos não vai a log, span, métrica nem à mensagem de erro. O span `output_check` leva `agora.output_check.verdict` (`passed`, `flagged`, `failed`), `agora.output_check.score`, `agora.output_check.latency_ms`, `agora.output_check.reason` e o `agora.run.id` de todo span do run; a barreira de saída aceita o nome e os atributos. Métricas: `agora.output_check.count` por veredito e o histograma `agora.output_check.duration`, sem run, Room nem workspace. Os logs "output check recorded" e "output check failed, trying again" levam o id do run, o tipo, a pontuação, a latência e o motivo.
- **Comando à parte.** `bun run --cwd apps/run-worker output-checker:try` pontua três respostas de exemplo contra a OpenAI de verdade, fora do `verify`.

## Alternativas rejeitadas

- **Checar antes do post, de forma síncrona:** põe o classificador no caminho crítico antes de sabermos se ele acerta em português; uma demora ou queda dele seguraria toda resposta (E11, P3).
- **Uma tabela `output_check` (ou `gate_decision`) no módulo `runs`:** o glossário chama tudo isso de um log só, e o painel (#311) leria duas fontes (E10).
- **Passar a resposta e as fontes como argumentos do passo:** o conteúdo entraria no histórico de novo, e a regra é o workflow passar ids. A entrada do `postReply` já está lá.
- **Ler a resposta do `message.posted` no banco:** as fontes não marcadas não são gravadas, e a citação tem só o trecho das marcadas; o histórico tem o que o post recebeu.
- **Usar o SDK da OpenAI ou o pi:** seria dependência nova ou um laço de agent para uma chamada só; a Responses API por HTTP é curta e o teste a prende a um servidor falso na rede.
- **Gravar a falha da primeira tentativa:** a segunda, que responderia, encontraria o run já julgado.
- **Ligar o checker por padrão:** custaria uma chamada por resposta citada em todo ambiente sem que ninguém decidisse; fica desligado sem modelo.
- **Contar no histograma o tempo do passo inteiro:** inclui a leitura do histórico e o banco; o que interessa calibrar é o classificador.

## Consequências

- O painel em Manage → Runs (#311) lê os vereditos no `audit_entry`, com o `run_id`. Um ticket do gate (#308) que acrescente tipos `gate.*` usa a mesma coluna `run_id` e estende a constraint por tipo; quem entrar depois traz `development` e resolve.
- Trocar para o Jev é escrever outro adaptador da mesma porta e escolhê-lo no `main.ts`; o passo, o log e a telemetria não mudam.
- Sair da sombra (segurar a resposta) muda a ordem do workflow e a política de falha (P3); pede outro ADR.
- Toda resposta citada com o checker ligado custa uma chamada a mais à OpenAI, que vê de novo a resposta e os trechos; o DPA é o que já existe com ela (P4).
- O worker precisa do cliente do Temporal na activity (`Context.client`) para ler o histórico; um worker sem conexão nativa não roda o passo.
- Proibido: o passo segurar, atrasar ou alterar o post; texto da resposta ou dos trechos em log, span, métrica ou erro; mais de um veredito por run.

## Como é conferido

- `apps/run-worker/src/workflows/output-check.wf.test.ts`: a resposta com fontes grava o veredito e o classificador recebe a resposta e o trecho; sem fontes, nada é chamado; `unsupported` grava `flagged` sem mudar a Room; a falha grava `failed` com `error` depois de duas tentativas, e o run fica `done`, `posted`; a demora de 30 s não atrasa o post (a resposta está na Room enquanto o classificador ainda não respondeu) e grava `failed` com `timeout`; sem o checker, o histórico do run tem só os passos de antes.
- `packages/domain/src/modules/runs/check-run-reply.int.test.ts`: um veredito por run, a falha só na última tentativa, outro workspace recebe `run_not_found` e não lê o veredito, e nenhuma linha de log leva o texto.
- `packages/domain/src/adapters/openai/openai-output-checker.adapter.int.test.ts`: a chamada à Responses API (chave, modelo, `store: false`, saída estruturada) contra a OpenAI falsa na rede, e as falhas (status, recusa, fora do esquema, sinal abortado).
- `apps/run-worker/src/telemetry.int.test.ts`: palavra-canário de ponta a ponta, com a API e o worker em processos: o span, o log e as métricas do veredito, e o texto que o classificador recebeu ausente de tudo o que sai. `packages/telemetry/src/trace-output-check.unit.test.ts`: o span pela barreira de saída.
- `apps/run-worker/src/workflows/replay.wf.test.ts`: a história `before-302/*/agent-run-posted-cited.json`, gravada pelo workflow de antes, repete; sem o `patched()`, falha por não-determinismo.
- `apps/run-worker/src/config.unit.test.ts`: o checker desligado sem modelo, o limite padrão e o teto abaixo de 10 s.

## Quando rever

Quando a avaliação em português disser quanto o classificador acerta (sair da sombra, P3); quando o Jev entrar (P4); quando `agora.output_check.duration` passar dos 2 s propostos para fora da sombra; ou quando a taxa de `failed` mostrar que 8 s e uma nova tentativa não bastam.

## Em linguagem simples

Depois que o agent posta uma resposta que usou documentos, um segundo modelo da OpenAI lê a resposta e os trechos e diz se ela tem apoio neles, com uma nota de 0 a 1. Por enquanto ele só observa: a resposta já está na Room, nada é segurado, e se ele errar, demorar ou cair, ninguém na Room percebe. A nota fica no log de auditoria, para o painel mostrar e para sabermos se ele merece segurar respostas no futuro. Custa uma chamada a mais à OpenAI por resposta citada, e só quando alguém liga a configuração; o texto não vai para nenhum registro técnico.
