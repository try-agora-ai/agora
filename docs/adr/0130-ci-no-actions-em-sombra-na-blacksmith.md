# ADR-0130: O CI volta a rodar no GitHub Actions, pago, em runners da Blacksmith, em sombra ao lado do `local-ci`

Status: proposta; o Actions sai da sombra e vira o portão de merge na `development`, com o `local-ci` como reserva (#1148); o pull request roda só os jobs que cabem no orçamento, e os pesados ficam para a suíte completa da `development` (#1090); fora de pull request, o `ci.yml` publica o status `nightly` (#1086); o pull request que muda `packages/contracts` roda também as suítes de `apps/web` e `apps/api` (#1211); o pull request que muda um pacote roda os testes de guarda dele (#1280)
Data: 2026-11-17
Origem: #1083 (direcionamento do fundador de 2026-11-17: o CI mais rápido possível sem deixá-lo mentir). Emenda o ADR-0087 na parte "sem pagar GitHub Actions"; os portões do ADR-0087 não mudam.

## Contexto

O ADR-0087 descartou pagar o Actions, e desde 2026-10-16 o GitHub não executa job neste repositório por bloqueio de cobrança; desde 2026-11-03 todo workflow só dispara à mão. A verificação roda como `local-ci` na máquina de desenvolvimento: p50 de 448 s e p95 de 922 s em 107 execuções, sem e2e, numa fila serializada que divide a máquina com os autores. A meta do fundador é o resultado de um pull request em menos de 2 min no p50 e 3 min no p95, sem retry, sem timeout maior e sem teste pulado. Em 2026-11-17 um disparo manual do `ci.yml` executou os jobs em runners da Blacksmith, que cobra à parte do plano do GitHub.

## Decisão

- **`ci.yml` roda em todo pull request e em todo push na `development`; `pr-format.yml`, em todo pull request** (`opened`, `edited`, `reopened`, `synchronize`), nos runners da Blacksmith. Um push novo num pull request cancela a execução anterior dele; cada commit da `development` fica com a sua.
- **Em sombra.** O portão continua o status `local-ci` no commit exato (ADR-0087); o resultado do Actions não bloqueia merge. `node scripts/ci-shadow.mjs` lista, por commit, onde os dois discordam, e p50 e p95 de cada um medidos só nos commits que têm os dois.
- **Mesmo escopo do `local-ci` em pull request.** O e2e fica fora de pull request (ADR-0092) e a mutação sai do workflow (ADR-0114). Emenda do #1084, por decisão do fundador de 2026-11-18: o plano é o mesmo do `local-ci` (`scripts/ci-plan.mjs`), em jobs paralelos; num pull request roda o que o diff alcança, como no `local-ci`, e num push na `development` roda a suíte inteira, antes de qualquer coisa chegar à `main`.
- **Máquinas.** 4 vCPU para lint/tipos/testes, Rust, imagens e e2e; 2 vCPU, a menor, para o modelo de arquitetura, o formato do pull request e os workflows manuais.
- **Toda action fixada por SHA,** inclusive o checkout da Blacksmith (`useblacksmith/checkout`), com a versão em comentário. Cache de Rust (`Swatinem/rust-cache`) e do Chromium do Playwright (`actions/cache`), que na Blacksmith vão para o cache dela.

## Emenda (#1148): fim da sombra

Data: 2026-11-18. O fundador antecipou a troca, sem esperar as duas semanas de comparação: o Actions ficou verde na `development` em 2026-11-18 (runs 44380410582, 44410167020 e 44421166678), e o `local-ci` vinha derrubando publicações pela carga da máquina. O Actions passa a ser o portão de merge na `development` (emenda do ADR-0087): a execução do `ci.yml` e a do `pr-format.yml` daquele pull request e commit precisam concluir `success`. O `local-ci` fica como reserva, por decisão do fundador, quando o Actions estiver fora do ar. O item "Em sombra" abaixo e a primeira alternativa rejeitada descrevem o estado até esta emenda. Riscos aceitos: pouco histórico de execuções verdes e custo recorrente da Blacksmith. O `ci-shadow.mjs` continua comparando enquanto o `local-ci` existir (#1094).

## Emenda (#1090): pull request leve

Data: 2026-11-18. Decisão do fundador: "se tiver muito pesado algum desses testes, tira, corta fora. Não precisa rodar tudo agora, toda hora. A gente tá rodando muito CI, muito teste. Vamos deixar lá pro final, para mais tempo." Cada job tem um orçamento de tempo (ADR-0015). Num pull request só roda, entre os jobs que o diff alcança, quem cabe no orçamento medido no Actions: plano, formato do pull request, audit, estático, typecheck, build, `readers packages/domain`, modelo de arquitetura e os testes de `packages/contracts` e `packages/telemetry`. Os testes de `apps/api`, `apps/web`, `apps/connectors`, `apps/run-worker` e `packages/domain`, `test:scripts`, os leitores com banco, o Rust e as imagens rodam só na suíte completa do push na `development`, com o limite medido mais folga, e o e2e continua fora do pull request (ADR-0092). A lista é `PULL_REQUEST_JOBS`, em `scripts/ci-matrix.mjs`: um job que ficar rápido (#1088) volta ao pull request por uma linha, com o orçamento do pull request (o Rust como `rust`, cada grupo de imagens como `images <grupo>`). Nenhum teste é apagado. Isso substitui, para o Actions, o item "Mesmo escopo do `local-ci` em pull request". Risco aceito: um pull request pode entrar sem que os testes pesados do pacote que ele tocou tenham rodado no Actions; a `development` acusa depois do merge. Enquanto o #1086 não entra, esse aviso é fraco: o vermelho de um push na `development` aparece só na execução dele no Actions, e o aviso `BASE_RED` que os pull requests seguintes recebem vem da rodada noturna local (`bun run ci:nightly`), uma vez por noite. Com o #1086, o próprio push publica o status noturno. Antes do merge, a prova continua sendo o `bun run verify:changed` do autor, que roda os testes dos pacotes alcançados pelo diff.

## Emenda (#1211): o contrato muda, a web e a API rodam

Data: 2026-11-19. Em 2026-11-19 a foto de perfil (#1203) acrescentou um campo ao formato de pessoa em `packages/contracts` e deixou a `development` vermelha duas vezes (#1207, pull requests #1209 e #1210): os testes de `apps/web` e `apps/api` que comparam o formato exato só falharam depois do merge, como já tinha acontecido com a tela da assinatura (#1184). Exceção à emenda do #1090, proposta pelo worker da #1207 e adotada pelo orquestrador como ajuste da regra de CI leve do fundador, revisável por ele: quando o diff de um pull request toca `packages/contracts`, o pull request roda também `test apps/web` e `test apps/api`, com o mesmo orçamento que eles têm na suíte completa do push. Só rodam quando os próprios arquivos de contrato do diff os alcançam no plano (`scripts/ci-plan.mjs`): um arquivo de `packages/contracts` que não muda o que o app roda (um `README.md`, só os `scripts` do `package.json`) ou um teste do pacote não os traz, nem ao lado de uma mudança em outro lugar que ponha a suíte da web no plano. Os demais pull requests continuam leves, e os outros jobs pesados continuam só no push. A regra é `contractConsumers`, em `scripts/ci-matrix.mjs`. Custo aceito: os pull requests de contrato esperam pelas duas suítes, até o orçamento delas.

## Emenda (#1280): o pacote muda, as guardas dele rodam

Data: 2026-11-23. O PR #1274 (#1265) entrou na `development` gravando um evento com autor agent fora de `postRunReply`, o que o teste de guarda `only-check-before-post` de `packages/domain` proíbe, com o CI verde (run 45120320897). A falha só apareceu no PR seguinte, #1275, que não toca `packages/domain` (run 45120467559, job `readers packages/domain` vermelho); no PR #1277, que toca, o job nem rodou (run 45120797284, `tests=[]`). Causa: o plano (`scripts/ci-plan.mjs`) troca os leitores de um pacote pela suíte inteira dele quando o diff alcança o pacote, porque a suíte já os contém; desde a emenda do #1090 a suíte de `packages/domain` não roda no pull request, e o `forEvent` descartava o job `test packages/domain` e, com ele, as guardas. Quem não tocava o pacote recebia o job `readers packages/domain`, que está na lista; quem tocava, não. Correção, no espírito do CI leve do fundador: quando o plano de um pull request tem a suíte inteira de um pacote que não roda nele, o pull request roda os testes de guarda desse pacote, os leitores sem banco (`onlyFiles` em `READERS`), num job `readers <pacote>` com o orçamento do pull request. Hoje só `packages/domain` tem guardas assim; um pacote que ganhar uma entra pela mesma regra. Os leitores com banco (`apps/run-worker`) continuam só na suíte completa. A regra é `packageGuards`, em `scripts/ci-matrix.mjs`, e o teste é `scripts/ci-matrix.test.mjs`. Medida: o job leva cerca de 10 s no Actions (run 45120467559) e corre em paralelo aos checks, que levam 20 s; a execução do PR #1275, com ele, durou 55 s, e a do #1277, sem ele, 54 s.

## Alternativas rejeitadas

- **Trocar o portão já para o Actions:** sem duas semanas de comparação não se sabe se ele concorda com o `local-ci`; um CI rápido que mente é pior que um lento.
- **Runners do próprio GitHub:** a cobrança está bloqueada e eles são mais lentos que os da Blacksmith.
- **O #1069 como veio:** trocava só o rótulo dos runners, usava o checkout por tag móvel e não religava gatilho nenhum.

## Consequências

- Mais fácil: cada pull request ganha um segundo resultado, numa máquina que não é a dos autores, e os números de velocidade passam a vir de execuções reais.
- Mais difícil: cada pull request custa minutos da Blacksmith, um job por passo do plano; o Rust e as imagens rodam quando o diff os toca, como no `local-ci`, e sempre num push na `development` (#1084); desde o #1090, só no push na `development`.
- Um X vermelho do Actions não barra merge; quem decide é o `local-ci`. Divergência é investigada como defeito de um dos dois.

## Quando rever

Depois de duas semanas de comparação: se não houver divergência por código, decidir se o Actions vira o portão (nova ADR que emenda o ADR-0087). Também se o custo mensal da Blacksmith passar do que o fundador aceitar.

## Em linguagem simples

A verificação automática volta a rodar na nuvem a cada mudança, numa máquina alugada mais rápida, mas por enquanto só observa: quem ainda decide se algo entra é a verificação feita na nossa máquina. Durante duas semanas comparamos as duas; se concordarem e a da nuvem for bem mais rápida, ela pode passar a decidir.
