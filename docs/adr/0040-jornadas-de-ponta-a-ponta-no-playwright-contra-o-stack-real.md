# ADR-0040: As jornadas de ponta a ponta rodam no Playwright contra o stack real que o próprio teste sobe, com o provedor de modelos simulado na rede

Status: proposta
Data: 2026-10-17
Origem: #23

## Contexto

A #23 pede um teste que percorra os sete passos da demonstração do épico Room viva em dois navegadores, com um provedor de modelos simulado (resposta fixa e atraso controlado) e o reinício real do run worker no passo 5. Até aqui não havia teste no navegador: cada parte foi provada isolada, por Vitest. O teste precisa reiniciar um processo, o que um fake dentro do processo do teste não permite.

## Decisão

- As jornadas ficam em `e2e/*.spec.ts`, no Playwright (`@playwright/test`), só no Chromium, com um contexto de navegador por pessoa.
- O setup global (`e2e/support/stack.ts`) sobe, a cada execução, um banco próprio com as migrations reais, o Valkey de teste, o servidor de desenvolvimento do Temporal pelo `TestWorkflowEnvironment.createLocal()` do SDK, a API do código-fonte e a web construída (`vite build`) e servida pelo `vite preview`, que encaminha `/api` como o servidor de desenvolvimento, e grava os dados com os próprios comandos (`src/seed.ts` e `src/seed-demo.ts`). No fim, derruba tudo e apaga o banco.
- O run worker é o de produção (`apps/run-worker/src/main.ts`), num processo que o teste inicia, para com `SIGTERM` e inicia de novo.
- Só dois terceiros são trocados, por configuração que a produção recusa: a identidade, pela entrada sem provedor (ADR-0027), e o provedor de modelos, por um servidor HTTP que fala a API de Responses da OpenAI (`e2e/support/fake-model.ts`), apontado por `OPENAI_BASE_URL`. O adaptador do pi e o SDK do provedor rodam de verdade.
- Cada serviço roda num grupo de processos próprio e é encerrado pelo PID do grupo, nunca por nome.
- `bun run test:e2e` fica fora do `bun run verify` e tem um job próprio no CI ("End-to-end journeys").
- O mesmo provedor simulado serve à demonstração manual (`bun run demo:model`), e o `bun run dev` aceita `DEV_RUN_WORKER=false` para o worker rodar num terminal próprio.

## Alternativas rejeitadas

- **`FakeAgentRuntime` dentro do worker, como no `doomed-worker.ts`:** o worker deixaria de ser o de produção, e o passo 5 provaria um worker de teste. O fake na rede mantém o `main.ts`, o adaptador e o SDK.
- **`webServer` do Playwright para subir a API e a web:** as portas são fixas na configuração, e dois worktrees disputariam a mesma. O setup global escolhe portas livres a cada execução.
- **Servidor do Temporal do `compose.yaml`:** guarda os runs entre execuções e é dividido com o `bun run dev`. O do SDK é efêmero e é o que os testes de workflow já usam.
- **Cypress:** um contexto por pessoa no mesmo teste não é o modelo dele; o Playwright abre vários contextos isolados num navegador só.
- **Servidor de desenvolvimento do Vite para a web:** transforma cada módulo na primeira carga, e sob carga abortou parte dessas requisições; a página de entrada não chegou a aparecer numa execução. O build servido pelo preview é o que vai para produção.
- **Rodar no `bun run verify`:** pede o navegador instalado e baixa o binário do Temporal na primeira vez, e soma cerca de um minuto a cada verificação.
- **`SIGKILL` no passo 5:** o `worker-failure.wf.test.ts` já prova a queda brusca no nível do workflow. O roteiro manual reinicia com `Ctrl+C`, que é `SIGINT`, e um deploy manda `SIGTERM`: o teste reinicia como o roteiro.

## Consequências

- O teste exercita a pilha inteira, inclusive o empacotamento dos workflows a cada início do worker, que leva alguns segundos.
- Um defeito de integração entre web, API, Temporal e worker passa a aparecer no CI, desde que o job rode: o `bun run verify` local não o pega.
- O navegador precisa ser instalado uma vez por máquina (`npx playwright install --only-shell chromium`).
- Proibido: interceptar chamadas da API no navegador (deixa de ser fim a fim) e chamar um provedor de modelos de verdade no teste.

## Como é conferido

`bun run test:e2e`, no job "End-to-end journeys" do `.github/workflows/ci.yml`. O `bun run check:deps` não confere o `package.json` da raiz, onde o Playwright entrou: só revisão.

## Quando rever

O job passar de cinco minutos; uma jornada falhar sem mudança de código duas vezes no mesmo mês; ou o produto ganhar um segundo navegador-alvo.

## Em linguagem simples

Há agora um teste que abre dois navegadores e faz a demonstração inteira sozinho, como uma pessoa faria, inclusive desligar e religar o serviço que executa o agent no meio de uma resposta. Ele sobe o Ágora completo na hora e só finge duas coisas: o login e o modelo de IA, que responde um texto fixo, sem custo. Leva cerca de um minuto e roda à parte da verificação de sempre.
