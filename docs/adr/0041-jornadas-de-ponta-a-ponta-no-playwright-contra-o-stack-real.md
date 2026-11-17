# ADR-0041: As jornadas de ponta a ponta rodam no Playwright contra o stack real que o próprio teste sobe, com o provedor de modelos simulado na rede

Status: proposta; sem o contêiner do índice vetorial, que foi para o Postgres do Core (ADR-0128)
Data: 2026-10-17
Origem: #23. Emendado pela #261 (2026-10-23): o mesmo stack sobe também o Core, o cofre e os Connectors de verdade, e só os terceiros da Library são falsos (o OAuth, o Notion, o Drive e o embedder), para a jornada dos seis passos do épico 2.

## Contexto

A #23 pede um teste que percorra os sete passos da demonstração do épico Room viva em dois navegadores, com um provedor de modelos simulado (resposta fixa e atraso controlado) e o reinício real do run worker no passo 5. Até aqui não havia teste no navegador: cada parte foi provada isolada, por Vitest. O teste precisa reiniciar um processo, o que um fake dentro do processo do teste não permite.

## Decisão

- As jornadas ficam em `e2e/*.spec.ts`, no Playwright (`@playwright/test`), só no Chromium, com um contexto de navegador por pessoa.
- O setup global (`e2e/support/stack.ts`) sobe, a cada execução, um banco próprio com as migrations reais, o Valkey de teste, o servidor de desenvolvimento do Temporal pelo `TestWorkflowEnvironment.createLocal()` do SDK, a API do código-fonte e a web construída (`vite build`) e servida pelo `vite preview`, que encaminha `/api` como o servidor de desenvolvimento, e grava os dados com os próprios comandos (`src/seed.ts` e `src/seed-demo.ts`). No fim, derruba tudo e apaga o banco.
- O run worker é o de produção (`apps/run-worker/src/main.ts`), num processo que o teste inicia, para com `SIGTERM` e inicia de novo.
- Só dois terceiros são trocados, por configuração que a produção recusa: a identidade, pela entrada sem provedor (ADR-0027), e o provedor de modelos, por um servidor HTTP que fala a API de Responses da OpenAI (`e2e/support/fake-model.ts`), apontado por `OPENAI_BASE_URL`. O adaptador do pi e o SDK do provedor rodam de verdade.
- Cada serviço roda num grupo de processos próprio e é encerrado pelo PID do grupo, nunca por nome.
- **A Library (#261).** O setup global sobe também, a cada execução:
  - o Core e o cofre pelos binários das próprias imagens: `rust/crates/<crate>/Dockerfile` é construído como no `scripts/smoke-images.sh`, com uma tag da execução, o binário é copiado para `node_modules/.cache/e2e-rust/<execução>` e roda como processo do teste, num grupo próprio, como os demais; a imagem é removida logo depois, e o cache de build fica;
  - um Qdrant e um servidor S3 da execução, contêineres das imagens fixadas no `compose.yaml`, com a porta só em 127.0.0.1, removidos pelo nome no fim;
  - os Connectors do código-fonte, cada serviço com o seu banco (`agora_test_e2e_<execução>_core`, `_credentials`, `_connectors`) e tokens da execução;
  - os terceiros, falsos na rede (`e2e/support/fake-sources.ts`): o OAuth do Notion e do Google (`e2e/support/fake-oauth.ts`, que aprova na hora e troca cada código uma vez), e o Notion e o Drive pelos fakes que os testes dos Connectors já usam (`apps/connectors/src/testing/fake-notion.ts` e `fake-drive.ts`, com os mesmos workspaces gravados). O cofre aponta para eles pelas variáveis `CREDENTIALS_<NOTION|GOOGLE>_*_URL`, e os Connectors, pelas `CONNECTORS_*_API_URL`. O embedder é o falso do próprio Core, escolhido por `CORE_EMBEDDER=fake` (#504).
- **O teste muda a fonte por um controle HTTP** dos fakes, no processo do setup global: o spec manda criar e apagar a página (`changeSource`), e os Connectors a encontram pelo ciclo e pela varredura de verdade.
- **Os intervalos dos ciclos são curtos por configuração**, nunca por espera no teste: o ciclo e a varredura do Notion e o ciclo do Drive a cada segundo, e o intervalo mínimo entre chamadas a 1 ms. O teste espera estados: a contagem de documentos da Connection, a resposta postada, o fim do run, o span da tool.
- **O provedor de modelos simulado chama a tool e cita** (`FakeModel`, `tool_call` e a resposta escrita a partir dos trechos que a tool devolveu na mesma requisição); o corpo é lido só para achar os trechos, e não é guardado nem impresso.
- **O trace do run é conferido no teste:** o run worker da jornada manda os spans a um receptor OTLP do próprio teste (`@agora/telemetry/testing`).
- `bun run test:e2e` fica fora do `bun run verify` e tem um job próprio no CI ("End-to-end journeys").
- O mesmo provedor simulado serve à demonstração manual (`bun run demo:model`), e o `bun run dev` aceita `DEV_RUN_WORKER=false` para o worker rodar num terminal próprio.

## Alternativas rejeitadas

- **`FakeAgentRuntime` dentro do worker, como no `doomed-worker.ts`:** o worker deixaria de ser o de produção, e o passo 5 provaria um worker de teste. O fake na rede mantém o `main.ts`, o adaptador e o SDK.
- **`webServer` do Playwright para subir a API e a web:** as portas são fixas na configuração, e dois worktrees disputariam a mesma. O setup global escolhe portas livres a cada execução.
- **Servidor do Temporal do `compose.yaml`:** guarda os runs entre execuções e é dividido com o `bun run dev`. O do SDK é efêmero e é o que os testes de workflow já usam.
- **Core falso na jornada da Library:** a issue pede o Core real, e é nele que estão o filtro obrigatório, a idempotência e a remoção que o passo 6 prova. O fake do Core dos Connectors só aceita e devolve.
- **`cargo run` para o Core e o cofre:** pede o Rust instalado em toda máquina que roda o e2e; o Docker o teste já pede para o Qdrant e o S3, e o binário da imagem é o que vai para o staging.
- **Rodar o Core e o cofre como contêineres:** para chegar ao Postgres, ao Qdrant e aos fakes da máquina, precisariam de `--network host` ou de endereços próprios para cada um; o binário fora do contêiner roda como os outros processos do teste.
- **O Qdrant e o S3 do `compose.yaml`:** o Core fixa o prefixo das collections (`agora`), então o teste escreveria na mesma collection do Core de desenvolvimento; e o S3 pediria o SDK na raiz para criar o bucket do teste.
- **Os fakes do Notion e do Drive no processo do spec, com os Connectors iniciados por ele:** a API, que sobe no setup global, precisa do endereço dos Connectors na partida, e uma porta reservada antes ficaria livre por um minuto, ao alcance de qualquer conexão da máquina.
- **Cypress:** um contexto por pessoa no mesmo teste não é o modelo dele; o Playwright abre vários contextos isolados num navegador só.
- **Servidor de desenvolvimento do Vite para a web:** transforma cada módulo na primeira carga, e sob carga abortou parte dessas requisições; a página de entrada não chegou a aparecer numa execução. O build servido pelo preview é o que vai para produção.
- **Rodar no `bun run verify`:** pede o navegador instalado e baixa o binário do Temporal na primeira vez, e soma cerca de um minuto a cada verificação.
- **`SIGKILL` no passo 5:** o `worker-failure.wf.test.ts` já prova a queda brusca no nível do workflow. O roteiro manual reinicia com `Ctrl+C`, que é `SIGINT`, e um deploy manda `SIGTERM`: o teste reinicia como o roteiro.

## Consequências

- O teste exercita a pilha inteira, inclusive o empacotamento dos workflows a cada início do worker, que leva alguns segundos.
- Um defeito de integração entre web, API, Temporal e worker passa a aparecer no CI, desde que o job rode: o `bun run verify` local não o pega.
- O navegador precisa ser instalado uma vez por máquina (`npx playwright install --only-shell chromium`).
- A jornada da Library (#261) leva cerca de 100 s, a maior parte esperando o sync terminar e a varredura tirar a página; a suíte inteira, cerca de 3 min. A primeira execução numa máquina constrói o Core e o cofre do zero, o que leva minutos; as seguintes, segundos.
- O e2e passa a precisar do Docker, além do Postgres e do Valkey.
- O Core da jornada não recebe o contexto do trace do run worker: o span `core.search` fica num trace à parte, sem o `agora.run.id`. O teste confere o run, a chamada ao modelo e a busca (o span `execute_tool search_library`) no mesmo trace; ligar o span do Core pede propagar o `traceparent` na chamada ao Core e lê-lo no Core.
- Proibido: interceptar chamadas da API no navegador (deixa de ser fim a fim) e chamar um provedor de modelos ou uma fonte de verdade no teste. A página de origem de uma citação, que abre em outra aba, é respondida pelo próprio teste: não é chamada da API.

## Como é conferido

`bun run test:e2e`, no job "End-to-end journeys" do `.github/workflows/ci.yml`. Os fakes da Library têm testes próprios em `bun run test:scripts` (`e2e/support/fake-oauth.test.ts` e `fake-model.test.ts`). O `bun run check:deps` não confere o `package.json` da raiz, onde o Playwright entrou: só revisão.

## Quando rever

O job passar de cinco minutos; uma jornada falhar sem mudança de código duas vezes no mesmo mês; ou o produto ganhar um segundo navegador-alvo.

## Em linguagem simples

Há agora um teste que abre dois navegadores e faz a demonstração inteira sozinho, como uma pessoa faria, inclusive desligar e religar o serviço que executa o agent no meio de uma resposta. Ele sobe o Ágora completo na hora e só finge duas coisas: o login e o modelo de IA, que responde um texto fixo, sem custo. Leva cerca de um minuto e roda à parte da verificação de sempre.

Desde a #261, há um segundo roteiro: o da Library. O Owner conecta o Notion e o Drive, monta uma Collection, dá acesso a uma pessoa, que a vincula à Room e pergunta ao agent; uma página nova aparece na busca e, apagada, some. O Ágora roda inteiro, com o núcleo de dados, o cofre e a sincronização de verdade; o login no Notion e no Google, o conteúdo deles e o modelo de IA são de mentira, sem conta nem custo. Leva perto de dois minutos e pede o Docker na máquina.
