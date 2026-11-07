---
name: testes
description: Disciplina de testes do Ágora — que tipo de teste cabe em cada situação, como escrevê-lo contra Postgres e Redis reais e em que ordem trabalhar com o teste antes do código. Use ao escrever ou alterar qualquer teste, ao começar a implementar uma issue, ao corrigir um bug, ao investigar um teste instável ou lento, ao decidir entre unidade, integração, workflow ou fim a fim, e ao criar factories ou fakes. Gatilhos: "escreve o teste", "testa isso", "corrige o bug", "teste falhando", "teste instável", "flaky", "TDD", "write a test", "add tests", "fix failing test", "mock", "factory", "vitest", "playwright". Não cobre onde o código de produção mora nem as fronteiras entre módulos e pacotes (use `arquitetura`).
metadata:
  revisada-em: "2026-11-07"
---

# Testes

O teste vem antes do código, uma fatia por vez, e você o vê falhar pelo motivo certo antes de implementar. A maioria dos testes é de integração, contra Postgres e Redis reais, pela interface pública do que está sendo testado. Só se simula o que é de terceiros.

> O setup de teste já existe e é a referência: `tests/` na raiz, `packages/domain/src/testing/` e os testes de `health` e de migrations. Os trechos sobre Rooms, `appendEvent`, permissões, fakes, SSE, Temporal e Playwright são **ilustrativos** e não foram compilados: antes de copiar um deles, confira o código e os testes reais do módulo.

## Limites

- Onde mora cada arquivo de produção, o que cada pacote pode importar, como escrever um caso de uso ou uma rota: chame a ferramenta Skill com `arquitetura`.
- Esta skill não define regras de produto. Os valores esperados de um teste de permissão vêm da issue; se a issue não diz, pergunte antes de inventar.

## Ciclo de trabalho

Siga na ordem. Cada passo tem um portão.

1. **Escolha uma fatia.** Um comportamento observável, do tamanho de um critério de aceite. Não escreva vários testes de uma vez "para adiantar": testes escritos em lote descrevem o código imaginado, não o comportamento.
2. **Escreva um teste e uma linha `// fails if: …`** dizendo qual defeito ele pega. Valores esperados são literais (`toBe(3)`, `toEqual([1, 2, 3])`), nunca calculados pelo código que está sendo testado.
3. **Rode só esse arquivo e veja falhar.** Cole a saída. A falha tem de ser da asserção. Erro de import, de tipo ou de setup não conta como vermelho: corrija e rode de novo até a asserção falhar.
4. **Escreva o menor código que faz passar.** Neste passo o diff não toca em nenhum arquivo de teste.
5. **Rode o arquivo, depois o pacote.** Tudo verde.
6. **Confirme que o teste detecta.** Quebre de propósito a linha central da implementação, veja o teste falhar, desfaça. Se ele continuar verde, o teste não testa o que diz.
7. **Próxima fatia.** Refatoração é um passo separado, com tudo verde antes e depois.

Se no passo 4 o teste parecer errado: pare, explique por quê, corrija o teste como um passo próprio e volte ao passo 3. Nunca ajuste a asserção para combinar com o que o código devolveu.

Para um bug: o primeiro passo é um teste que reproduz o bug e falha. Só depois vem a correção.

## Desculpa e realidade

| Desculpa | Realidade |
| --- | --- |
| "É simples demais para testar primeiro." | Código simples quebra. O teste leva um minuto e fica. |
| "Escrevo o teste depois de ver funcionar." | Teste que nasce verde não prova nada: você nunca o viu pegar o defeito. |
| "O teste falhou, então estava vermelho." | Só vale se a falha foi da asserção. Erro de import não é vermelho. |
| "O teste está errado, vou ajustar para passar." | Mudar o teste e o código no mesmo passo esconde qual dos dois estava errado. |
| "Vou mockar o banco para ficar rápido." | Lock, constraint e isolamento só existem no banco real. É onde estão os defeitos deste produto. |
| "Já testei à mão." | Teste manual não roda de novo amanhã nem no CI. |
| "Aumento o timeout / repito até passar." | Isso esconde uma corrida real. Ache a condição que falta esperar. |
| "A cobertura já está alta." | Linha executada não é decisão verificada. Falta o caso proibido. |

## Que teste cabe

Na dúvida, integração de caso de uso.

| Tipo | Arquivo | Quando | Como |
| --- | --- | --- | --- |
| Unidade | `*.unit.test.ts`, ao lado do código | Função pura. Obrigatório para o módulo de políticas de acesso (`policy`, funções `canX`) e para a seleção de quem responde a uma menção | Tabela de casos com `it.each` e valores literais; sem banco, sem rede, sem simulação |
| Integração de caso de uso | `*.int.test.ts`, ao lado do código em `packages/domain` | Padrão para toda regra de negócio | `makeTestDeps()` + factories + Postgres e Redis reais; confere o resultado lendo pelo próprio domínio |
| Concorrência | `*.int.test.ts` | Lock, `seq`, idempotência, corrida entre duas operações | `Promise.all` com várias conexões; afirma invariante, não ordem |
| Rota | `*.routes.int.test.ts` em `apps/api/src/routes` | Sessão, permissão, validação, formato de resposta e de erro | `createApp(deps).request(...)` contra o app real montado; resposta validada pelo schema de `packages/contracts` |
| SSE | `*.sse.int.test.ts` em `apps/api` | Retomada, evento ao vivo, encerramento, permissão | `app.request` + leitor de stream que para depois de N eventos; `Last-Event-ID` |
| Activity | `*.int.test.ts` em `apps/run-worker` | Efeito de uma activity | Chamar a função com `makeTestDeps()`; sem Temporal |
| Workflow | `*.wf.test.ts` em `apps/run-worker` | Ordem dos passos, nova tentativa, tempo limite, cancelamento, id repetido | Ambiente de teste do SDK do Temporal, worker real, activities falsas e tipadas |
| Replay | job do CI | Toda mudança em arquivo de workflow | Históricos gravados rodados contra o código atual |
| Adaptador | `*.adapter.int.test.ts` | A nossa tradução para o terceiro | Adaptador real com o terceiro simulado na borda de rede |
| Componente da web | `*.test.tsx`, ao lado do componente em `apps/web` | O que a tela mostra para cada resposta da API, inclusive erro e API fora do ar | Testing Library com o cliente tipado e os contratos reais; só a rede é simulada, por `fakeApiFetch` (`apps/web/src/testing/fake-api.ts`), que falha alto numa chamada sem roteiro |
| Fim a fim | `e2e/*.spec.ts` | Poucas jornadas: de quatro a seis no primeiro épico | Playwright com dois contextos de navegador na mesma Room |

O que não fazer com cada um: unidade não toca banco; rota não repete a lógica já coberta no caso de uso; workflow não testa regra de negócio (ela fica na activity e no domínio); componente da web não simula o cliente da API nem os schemas, só o `fetch`; fim a fim não cobre combinações de permissão nem validação de formulário.

## Onde mora

```
tests/                            # setup compartilhado pelos pacotes que usam banco
  constants.ts                    # número de workers, nomes dos bancos e prefixos do Redis
  global-setup.ts                 # banco modelo pelas migrations reais + um banco por worker; apaga os da execução no fim
  setup.integration.ts            # liga o worker ao seu banco; limpa antes de cada teste
  reset-after-file.ts             # #819: guarda o estado do processo uma vez por worker e o devolve
  setup.reset-after-file.ts       # registra essa devolução depois de cada arquivo de teste
  vitest.integration.ts           # integrationTest("<pacote>"), usado no vitest.config.ts do pacote
packages/domain/src/
  testing/                        # exportado como @agora/domain/testing
    worker.ts                     # initTestWorker(), resetTestWorker(), deleteTestWorkerKeys(), closeTestWorker(), createScratchDatabase(), missingDatabase(), urlForDatabase()
    index.ts                      # o que o pacote exporta: só o que está listado aqui
    deps.ts                       # makeTestDeps(), closeTestResources(), unreachableDb(), unreachableRedis()
    logger.ts                     # logger em memória usado por makeTestDeps(); interno, não exportado
    schema-conventions.ts         # schemaConventionProblems(), databaseTables(); interno, usado por schema.unit.test.ts e schema.int.test.ts
    factories/                    # (a criar) uma factory por entidade; cenários nomeados
    fakes/                        # (a criar) FakeAgentRuntime, FakeIdentityProvider, FakeMailer…
  modules/<módulo>/               # o teste mora ao lado do código
    check-health.ts               # exemplo real: modules/health
    append-event.int.test.ts      # (a criar) modules/rooms
    can-post.unit.test.ts         # (a criar) modules/policy
apps/api/src/
  routes/health.routes.int.test.ts
  testing/expect-json.ts          # confere status e valida o corpo com o schema de contracts
apps/web/src/
  App.test.tsx
  testing/fake-api.ts             # fakeApiFetch()
e2e/                              # jornadas do Playwright: room-viva.spec.ts, o stack em support/stack.ts
```

O setup da raiz não é importado por código de pacote. Ele chama `initTestWorker()` de `@agora/domain/testing`, e os testes pegam tudo por `makeTestDeps()`; assim nenhum pacote importa de fora de si.

## Regras

- **Postgres e Redis são reais, e o "Redis" é o Valkey 9.1 (ADR-0017).** O código, as variáveis e esta skill ainda dizem Redis até a renomeação; `packages/domain/src/platform/redis.int.test.ts` falha se os testes apontarem para um Redis de verdade, e mostra como testar Pub/Sub, expiração e contador contra o servidor. Sobem por `docker compose` na sua máquina e como service containers no CI. O esquema de teste é criado pelas migrations reais, porque um esquema criado de outro jeito não é o que vai para produção.
- **Um banco por worker do Vitest, `TRUNCATE` antes de cada teste.** Transação com rollback por teste não é usada: ela põe tudo numa conexão só, e um teste de lock passa sem nunca disputar o lock.
- **O nome do banco de teste leva o pacote e a execução: `agora_test_<pacote>_<execução>_w<N>`.** O `<pacote>` é o nome passado a `integrationTest("<pacote>")`, e a `<execução>`, um id sorteado pelo `global-setup` a cada vez. Sem eles, `domain` e `api` rodando ao mesmo tempo, ou o mesmo pacote em dois worktrees, recriam e apagam o banco um do outro. O prefixo do Redis segue a mesma regra (`test:<pacote>:<execução>:w<N>:`). Cada execução apaga os seus bancos no fim e segura um advisory lock enquanto roda; a próxima apaga os bancos de quem morreu sem soltar o lock.
- **Redis com prefixo por worker em chaves e em canais.** Canal de Pub/Sub ignora o número do banco; sem prefixo, um worker recebe os eventos do vizinho.
- **Cada teste cria os seus dados, num workspace novo, por factory.** Nada de dado criado em `beforeAll`: ele some no `TRUNCATE` do segundo teste.
- **Todo comportamento com dados de um workspace tem um caso com dois workspaces**, provando que um não enxerga o outro. Todo comportamento com permissão tem o caso negado (sem sessão, sem papel, não membro). Suíte que só testa o usuário certo nunca viu o caminho proibido.
- **Confira pelo domínio, não por `select` direto.** Leia pelo caso de uso de leitura ou pela rota. Um `select` prova que a linha existe, não que quem deveria consegue lê-la, e quebra em toda refatoração.
- **Só se simula o que é de terceiros**, com um fake que implementa a nossa interface: `AgentRuntime`, identidade, email, provedor de modelos. Não use `vi.mock` em módulo do próprio repositório: o teste deixa de saber o que é real.
- **Concorrência afirma invariante.** "N escritas simultâneas resultam em `seq` de 1 a N sem repetição" vale em qualquer intercalação. "O primeiro a chegar tem `seq` 1" depende do agendador.
- **Quando a ordem importa, force-a com uma barreira observável** (o Postgres dizendo que há alguém esperando o lock, uma promessa controlada por um fake). Sem `sleep` e sem repetir até passar.
- **Tempo e ids vêm das dependências** (`deps.clock`, `deps.ids`). Sem `Date.now()` no código testado e sem timers falsos em teste de integração: eles param os timers do driver do banco e o teste trava.
- **Nome do teste é uma frase sobre o comportamento:** "a removed member cannot post".
- **Não existe `.skip`, `.only`, `.todo`, `skipIf`, `runIf`, `fails`, nova tentativa automática nem aumento de timeout para fazer passar.** O lint e o `bun run check:patterns` barram os seis primeiros; o caso que não deu para escrever vai em "O que não foi feito" na descrição do pull request.
- **Helper de teste só é exportado quando um teste de outro pacote o usa.** Export sem uso falha no `bun run check:unused`, inclusive em `@agora/domain/testing`; um relógio fixo ou um logger em memória entram no `index.ts` no pull request do primeiro teste que precisar deles.

## O que um teste precisa limpar

Os pacotes com banco e a web rodam com `isolate: false` (#819): o worker fica vivo entre os arquivos, com os módulos, o `globalThis` e, na web, o jsdom e o react-dom. Rode com `--no-isolate --maxWorkers=1` para reproduzir um vazamento.

| Quem limpa | O quê |
| --- | --- |
| `tests/reset-after-file.ts`, depois de cada arquivo | `process.env`, valores de `globalThis` (um `fetch` trocado), `vi.stubEnv`, `vi.stubGlobal`, relógio falso e `vi.spyOn` |
| `apps/web/src/testing/setup.ts`, antes de cada teste | `Element.prototype.scrollIntoView`, na versão que responde uma Promise (#420) |
| `apps/web/src/testing/setup.ts` | Depois de cada teste: tela, `localStorage`, endereço, CSS do app. Depois de cada arquivo: título, `head`, atributos de `body` e `html`, e o `mouseDown` do react-dom |
| `setup.integration.ts` | Banco e Redis antes de cada teste; o que `makeTestDeps()` abriu depois de cada um |
| **O próprio teste** | Tudo o que ainda trabalha quando ele acaba (um follow, um servidor, um worker, uma assinatura): pare e espere, no `afterEach` ou no `finally`. O que ele mudou num módulo compartilhado: um `let` ou um `Map` no nível do módulo, `z.config(...)`, um provedor global. O que ele mudou num protótipo: nenhum hook alcança; use `vi.spyOn`, que o Vitest restaura |

- **Módulo guarda estado:** só o arquivo de setup roda de novo a cada arquivo de teste. Tudo o que ele importa continua carregado. Dependência externa (o react-dom) sobrevive até a `vi.resetModules()`, e o estado que ela consulta fica no `globalThis`, não num módulo nosso (`render-count.ts`).
- **Hook em helper:** `afterEach` no nível de um módulo importado só vale no primeiro arquivo que o carrega. Hook que vale para todos mora no arquivo de setup, ou o helper usa `onTestFinished`.
- **Ordem de carga:** teste que depende de um módulo carregado do zero chama `vi.resetModules()` e usa `import()` (`zod-config.test.ts`). Um contador da telemetria fica preso ao provedor do primeiro uso: leia por `recordMetricsInMemory`.
- **Teste que precisa de um processo só dele** (instrumentação que corrige um pacote ao carregar, por exemplo) inicia um processo filho. Um pacote inteiro assim fica com `integrationTest(nome, { isolate: true })`, com o motivo no `vitest.config.ts`.

## Esqueletos (ilustrativos)

Banco por worker e limpeza já existem; leia os arquivos em vez de reescrevê-los:

- `tests/global-setup.ts` cria o banco modelo com as migrations reais e copia um banco por worker; no fim, apaga os bancos da execução.
- `tests/setup.integration.ts` roda em cada worker: chama `initTestWorker()` com o banco e o prefixo do Redis daquele worker, `resetTestWorker()` antes de cada teste, `closeTestResources()` depois, e `deleteTestWorkerKeys()` depois do último.
- `packages/domain/src/testing/worker.ts` recusa rodar fora de um banco com `_test_` no nome e faz o `TRUNCATE` com `lock_timeout`, para uma transação esquecida virar erro em vez de travamento.

Um pacote novo que usa banco só precisa disto:

```ts
// <pacote>/vitest.config.ts
import { defineConfig } from "vitest/config";
import { integrationTest } from "../../tests/vitest.integration.ts";

export default defineConfig({ test: integrationTest("api") });   // lowercase letters only: becomes part of the database name
```

Concorrência do `appendEvent`:

```ts
// packages/domain/src/modules/rooms/append-event.int.test.ts (illustrative)
// fails if: two simultaneous writes get the same seq or leave a gap
it("40 simultaneous writes to the same Room result in seq 1 to 40", async () => {
  const deps = makeTestDeps();
  const { auth, room } = await scenario.room(deps);

  const results = await Promise.all(
    Array.from({ length: 40 }, (_, i) =>
      appendEvent(deps, auth, { roomId: room.id, eventId: `evt_${i}`, type: "message.posted", payload: { text: `m${i}` } })),
  );

  expect(results.filter((r) => !r.ok)).toEqual([]);
  const seqs = (await listEvents(deps, auth, { roomId: room.id })).map((e) => e.seq);
  expect(seqs).toEqual(Array.from({ length: 40 }, (_, i) => i + 1));
});
// Sibling cases: the same event_id sent by 10 callers (one event, the same seq for all);
// two Rooms in parallel (independent sequences).
```

Rota com permissão e isolamento:

```ts
// apps/api/src/routes/rooms.routes.int.test.ts (illustrative; the real shape is in health.routes.int.test.ts)
it("a member posts and gets 201 with the seq", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);                                  // real app: actual middleware, validation and errors
  const { room, alice } = await scenario.room(deps, { members: ["alice"] });

  const res = await app.request(`/rooms/${room.id}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", ...deps.identity.sessionFor(alice) },
    body: JSON.stringify({ eventId: "evt_1", text: "oi" }),
  });

  const body = await expectJson(res, 201, MessageResponse);    // validates against the packages/contracts schema
  expect(body.seq).toBe(1);
});

it("a person from another workspace gets 404 for the same Room", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { room } = await scenario.room(deps);
  const { owner: outsider } = await scenario.workspace(deps);  // second workspace

  const res = await app.request(`/rooms/${room.id}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", ...deps.identity.sessionFor(outsider) },
    body: JSON.stringify({ eventId: "evt_2", text: "oi" }),
  });

  expect(res.status).toBe(404);                                // the same response as for a Room that does not exist
  expect(await listEvents(deps, authOf(room), { roomId: room.id })).toEqual([]);
});
```

Fake de `AgentRuntime`:

```ts
// packages/domain/src/testing/fakes/agent-runtime.ts (illustrative)
export class FakeAgentRuntime implements AgentRuntime {
  readonly calls: RunInput[] = [];                              // its own observable state
  private script: Array<RunOutput | Error | Promise<RunOutput>> = [];

  willReturn(out: RunOutput) { this.script.push(out); return this; }
  willFail(err: Error) { this.script.push(err); return this; }
  willWaitFor(p: Promise<RunOutput>) { this.script.push(p); return this; }  // delay controlled by the test

  async run(input: RunInput): Promise<RunOutput> {
    this.calls.push(input);
    const next = this.script.shift();
    if (next === undefined) throw new Error("FakeAgentRuntime: unscripted call"); // fails loudly
    if (next instanceof Error) throw next;
    return next;
  }
}
```

Um fake presta quando implementa a interface inteira, guarda o que recebeu em vez de exigir `toHaveBeenCalledWith`, e falha alto numa chamada que o teste não previu.

## Armadilhas

- 2026-10-10 — Teste "concorrente" escrito com `for … await` → é sequencial, nunca disputa o lock → conte as conexões em uso durante o teste ou remova o lock e veja se falha.
- 2026-10-10 — `Promise.allSettled` sem olhar os rejeitados → o erro de constraint some e o teste passa → use `Promise.all` ou afirme que a lista de rejeitados é vazia.
- 2026-10-10 — Asserção por contagem global (`count(*)` da tabela) → passa sozinho e falha em paralelo → conte dentro do workspace ou da Room do teste.
- 2026-10-10 — `VITEST_POOL_ID` usado com a base errada → o worker aponta para um banco que não existe ou para o do vizinho → no Vitest 5 ele vai de 1 a `maxWorkers`; `tests/constants.ts` assume isso, confira ao trocar de versão.
- 2026-10-11 — Dois pacotes com o mesmo nome em `integrationTest(...)` → um apaga o banco de teste do outro no meio da suíte → um nome por pacote.
- 2026-10-16 — O servidor continua lendo o banco depois do fim do teste (o follow de um stream SSE já fechado confere o acesso) → a leitura cruza o `TRUNCATE` do teste seguinte e dá `deadlock detected` → o `makeTestDeps()` tem um pool próprio, encerrado no `afterEach`, que espera as consultas em andamento e recusa as novas; não troque `deps.db` pelo pool do worker para rodar código do servidor.
- 2026-10-16 — Banco descartável (`createScratchDatabase()`) só para ter um Postgres que o teste pode encerrar → o `DROP DATABASE` espera um checkpoint forçado, que com outra suíte em paralelo passou dos 5 s do teste, e o teste seguinte tropeçou na criação que continuava → encerre o pool próprio do `makeTestDeps()`; banco novo só para quem testa migrations ou um processo à parte.
- 2026-10-23 — Dois clientes do Valkey com opções diferentes no mesmo processo (o da limpeza, sem reconexão, e o do `makeTestDeps()`) → o `@redis/client` guarda uma classe só, a das últimas opções em JSON, e refaz a dele a cada troca, uns 20 ms de CPU; era um terço da CPU do `sample-data.int.test.ts`, que passava dos 5 s com a máquina carregada (#335) → crie todo cliente por `createRedisClient`, que só varia a reconexão por função; teste lento sob carga pede um profile (`--execArgv=--cpu-prof`) antes de qualquer limite maior.
- 2026-10-24 — Porta "livre" escolhida pelo teste (`listen(0)`, ler, fechar) e passada a um processo filho → outro processo da máquina a toma antes do `listen` do filho, `EADDRINUSE` (#367) → o filho escuta em `PORT=0` e o teste lê a porta da linha `api listening`; um endereço onde nada escuta fica preso por um socket com `bind` e sem `listen`, mantido até o fim do teste.
- 2026-10-10 — Variável definida no `global-setup.ts` e lida no teste → são processos diferentes, chega `undefined` → passe pelo `provide`/`inject` do Vitest.
- 2026-10-10 — Conexão aberta no banco modelo durante `CREATE DATABASE … TEMPLATE` → a cópia falha → quem aplica as migrations fecha a própria conexão antes.
- 2026-10-10 — Teste de rota que injeta a sessão direto no contexto → o middleware de autenticação nunca roda → a sessão entra pelo fake de identidade, pelos cabeçalhos.
- 2026-10-10 — Ler um stream SSE até o fim → SSE não acaba, o teste trava até o timeout → leia N eventos, cancele o leitor e confira que a assinatura foi encerrada.
- 2026-10-10 — Erro lançado dentro do stream SSE do Hono → não passa pelo tratador de erros do app → teste o caso de erro dentro do stream de forma explícita.
- 2026-10-10 — Workflow testado como função comum, com o Temporal simulado → `Date.now()` e import proibido passam → use o ambiente de teste do SDK.
- 2026-10-10 — Activities falsas sem tipo → o workflow chama com argumentos que a activity real recusaria → declare o objeto com o tipo das activities reais.
- 2026-10-10 — Id de workflow determinístico tratado como garantia de execução única → a política padrão do Temporal permite rodar de novo um id já concluído → teste o início duplicado.
- 2026-10-10 — Os dois "usuários" do Playwright no mesmo contexto → dividem o cookie, o teste prova que uma pessoa vê a própria mensagem → um `browser.newContext()` por pessoa.
- 2026-10-10 — Contrato testado só pelo cliente tipado → o mesmo tipo errado dos dois lados concorda consigo → valide a resposta com o schema Zod no teste.
- 2026-10-10 — Glob de testes errado com "passar sem testes" ligado → CI verde com zero testes → confira o número de testes executados na saída.

- 2026-11-03 — Helper com `afterEach(...)` no nível do módulo, com `isolate: false` → a limpeza só roda no primeiro arquivo do worker, e o CSS do app ficou aplicado nos arquivos seguintes (#819) → hook no arquivo de setup.
- 2026-11-03 — `fireEvent.mouseDown` sem `mouseUp` numa aba → o react-dom guarda `mouseDown` e para de disparar `onSelect`, e o cursor do próximo arquivo nunca andou (#819) → o `setup.ts` da web solta o botão depois de cada arquivo.
- 2026-11-03 — Função de teste atribuída a um protótipo, com `??=` no setup → o `??=` mantém a função vazada, e o defeito que o setup existia para pegar passou verde nos arquivos seguintes do worker (#819) → o setup atribui em `beforeEach`.
- 2026-11-03 — Follow deixado aberto no fim do teste → a leitura na fila do pool encerrado falha 5 s depois, como rejeição sem tratamento dentro de outro arquivo; com um processo por arquivo ela sumia com o processo (#819) → pare o follow no `afterEach`.
- 2026-11-07 — `vi.getTimerCount()` com `isolate: false` → conta os timers do processo inteiro, e um timer agendado por trabalho que outro arquivo deixou entra na conta do teste (#964, #980) → conte com `ownTimers()` (`apps/web/src/testing/own-timers.ts`), que segue só a cadeia assíncrona do que roda em `run`; com `act` assíncrono, o `await` fica dentro do `run`.

## Verificação

```bash
bun run infra:up                              # once; the setup fails with the instruction if it is missing
bun run --filter <pacote> test <arquivo>      # during the cycle: only the file of the slice
bun run --filter <pacote> test                # then: the package
bun run verify:changed                        # before opening or updating the PR: static checks, types and affected tests
bun run verify                                # full CI, once on the final commit before merge (docs/DEVELOPMENT.md)
```

`<pacote>` é o nome no `package.json`: `@agora/domain`, `@agora/api`, `@agora/web`, `@agora/contracts`. `bun run --filter` só roda scripts, então `bun run --filter <pacote> vitest run …` não funciona. E é sempre `bun run test`: `bun test` é o test runner do Bun, que não roda os nossos testes.

Esperado: zero falhas, zero testes pulados, e o número de testes executados maior que antes. Só encerre quando passar. Se houver falha que já existia antes da sua mudança, relate pelo nome do teste em vez de ignorar ou "consertar" fora do escopo.

## Checklist

- [ ] Vi cada teste novo falhar pela asserção antes de implementar, e colei a saída.
- [ ] O passo que fez passar não alterou nenhum teste.
- [ ] Os valores esperados são literais.
- [ ] Quebrei a implementação de propósito e o teste detectou.
- [ ] Há o caso negado (sem sessão, sem papel, não membro) e o caso com dois workspaces.
- [ ] Políticas de acesso e seleção de menção têm teste de unidade em tabela.
- [ ] O que envolve lock, `seq` ou idempotência tem teste de concorrência que afirma invariante.
- [ ] Nenhum `vi.mock` de módulo próprio, `sleep`, `.skip`, `.only`, `.todo`, `skipIf`, `runIf`, nova tentativa ou timeout aumentado.
- [ ] Resposta e erro de rota validados contra o schema de `packages/contracts`.
- [ ] Mudança em workflow passou no replay.
- [ ] Verificação do autor verde (`bun run verify:changed`); falhas que já existiam foram relatadas. CI completo no commit final, conforme `docs/DEVELOPMENT.md`.

## Decisões que podem mudar

Estas escolhas foram tomadas para começar e serão revistas com o uso. Se uma delas atrapalhar, diga em vez de contornar. O porquê do banco real, do banco por worker e da ausência de rollback está no ADR-0007 (`docs/adr/`); mudar uma delas pede um ADR novo.

- `docker compose` local e service containers no CI, em vez de contêineres criados pelo próprio teste.
- Um banco por worker com `TRUNCATE`, sem modo de transação com rollback.
- Unidade obrigatória só para políticas de acesso e seleção de menção.
- De quatro a seis jornadas fim a fim no primeiro épico.
- Sem meta global de cobertura; o que se cobra é o caso negado e a detecção.

## Referências

- `references/esqueletos.md` — leia ao criar factories, um fake, um teste de SSE, de workflow do Temporal, de corrida com ordem forçada ou uma jornada do Playwright.
- Ideias de ciclo e de anti-padrões adaptadas de `mattpocock/skills` (`tdd`) e `obra/superpowers` (`test-driven-development`), ambas MIT, lidas em 2026-10-10 e reconciliadas com as regras acima (aqui a conferência é pelo domínio, não por `select`).
- Vitest: https://vitest.dev · Hono testing: https://hono.dev/docs/guides/testing · Temporal testing (TypeScript): https://docs.temporal.io/develop/typescript/testing-suite · Playwright: https://playwright.dev
