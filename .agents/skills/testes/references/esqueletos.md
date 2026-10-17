# Esqueletos de teste

Os itens 1 e 2 apontam para código real. Os demais são trechos **ilustrativos**, não compilados; troque cada um por um ponteiro para o arquivo real assim que ele existir.

Sumário: 1. Setup global do banco · 2. `makeTestDeps` · 3. Corrida com ordem forçada · 4. SSE · 5. Workflow do Temporal · 6. Política em tabela · 7. Playwright com duas pessoas

## 1. Setup global do banco

Já existe: leia `tests/global-setup.ts`, `tests/setup.integration.ts` e `tests/constants.ts`. Roda uma vez por execução, no processo principal do Vitest: cria um banco modelo com as migrations reais (`applyMigrations`, que abre e fecha a própria conexão) e copia um banco por worker. Os nomes levam o pacote e o id da execução (`agora_test_<pacote>_<execução>_w<N>`), o que o worker precisa chega por `provide`/`inject`, e a função devolvida pelo setup apaga os bancos da execução no fim.

Conta a fazer ao mexer: workers × `max` do pool precisa caber no `max_connections` do Postgres de teste.

## 2. `makeTestDeps`

Já existe: `packages/domain/src/testing/deps.ts`. Devolve dependências reais apontando para o Postgres e o Redis do worker, com relógio fixo e logger em memória. Quando chegarem os terceiros, os fakes entram aqui como padrão:

```ts
// packages/domain/src/testing/deps.ts (illustrative excerpt of what is missing)
    ids: sequentialIds(),
    identity: new FakeIdentityProvider(),
    agentRuntime: new FakeAgentRuntime(),
    mailer: new FakeMailer(),
    ...overrides,
```

Factories ficam em `testing/factories/`, uma por entidade, com padrões válidos. Passam pelo caso de uso real quando ele existe; inserção direta só para um estado que nenhum caso de uso produz. Valores únicos vêm de contador, não de aleatório. Cenários que se repetem ganham nome: `scenario.room(deps, { members: ["alice", "bob"] })`.

## 3. Corrida com ordem forçada

Quando o teste precisa que A aconteça antes de B, a barreira é algo que o sistema mostra, não um tempo de espera.

```ts
it("the second writer waits for the first and gets the next seq", async () => {
  const deps = makeTestDeps();
  const { auth, room } = await scenario.room(deps);

  const holder = await deps.db.$client.connect();   // another connection from the same worker pool
  await holder.query("BEGIN");
  await lockRoom(holder, room.id);                       // the same lock helper production uses

  const pending = appendEvent(deps, auth, newMessage(room.id, "evt_a"));   // no await
  await expect.poll(() => countLockWaiters(deps.db.$client), { timeout: 2_000, interval: 10 }).toBe(1);

  await holder.query("COMMIT");
  holder.release();

  const r = await pending;
  expect(r.ok && r.value.seq).toBe(1);
});

const countLockWaiters = async (p: pg.Pool) =>
  (await p.query("select count(*)::int as n from pg_locks where not granted")).rows[0].n;
```

Para corridas de negócio (remover um membro contra ele postar): teste as duas ordens em sequência, cada uma com resultado definido, e um teste concorrente que afirma a invariante ("depois de `member.removed` em `seq = k`, não há `message.posted` desse membro com `seq > k`").

Pool com mais de uma conexão, senão a concorrência é fictícia. Toda promessa disparada é aguardada antes do fim do teste.

## 4. SSE

```ts
it("reconnecting with Last-Event-ID delivers only what is missing, in order", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { room, alice, auth } = await scenario.room(deps, { members: ["alice"] });
  for (const n of [1, 2, 3, 4, 5]) await appendEvent(deps, auth, newMessage(room.id, `evt_${n}`));

  const res = await app.request(`/rooms/${room.id}/events/stream`, {
    headers: { ...deps.identity.sessionFor(alice), "Last-Event-ID": "3" },
  });
  expect(res.headers.get("content-type")).toContain("text/event-stream");

  const events = await readSse(res, { take: 2, timeoutMs: 2_000 });   // reads N events and cancels the reader
  expect(events.map((e) => e.id)).toEqual(["4", "5"]);
});
```

`readSse` é um utilitário de teste sobre `res.body.getReader()`, com limite de tempo que falha mostrando o que já chegou.

Casos a cobrir: retomada com `Last-Event-ID`; evento gravado enquanto o stream está aberto (a sequência recebida é contígua); evento ao vivo; encerramento (depois de cancelar o leitor, a contagem de assinantes da Room volta a zero, conferida com `expect.poll`); sem sessão responde 401 em JSON, não um stream; membro removido durante o stream tem o stream encerrado; erro dentro do stream.

## 5. Workflow do Temporal

```ts
let env: TestWorkflowEnvironment;
beforeAll(async () => { env = await TestWorkflowEnvironment.createLocal(); }, 120_000);
afterAll(async () => { await env?.teardown(); });

it("posts the reply exactly once after generating it", async () => {
  const calls: string[] = [];
  const activities: Activities = {                         // typed with the real activities
    generateReply: async () => { calls.push("generate"); return { text: "ok", usage: { input: 1, output: 1, cost: 0 } }; },
    postReply: async () => { calls.push("post"); },
  };
  const worker = await Worker.create({
    connection: env.nativeConnection,
    taskQueue: "wf-test",
    workflowsPath: fileURLToPath(new URL("../src/workflows/index.ts", import.meta.url)),
    activities,
  });

  await worker.runUntil(
    env.client.workflow.execute("agentRunWorkflow", { workflowId: "run_1", taskQueue: "wf-test", args: [{ runId: "run_1" }] }),
  );

  expect(calls).toEqual(["generate", "post"]);            // here the order is the workflow's contract
});
```

Casos por workflow: caminho feliz; activity que falha e é repetida; erro que não deve ser repetido; tempo limite (use o ambiente com salto de tempo só nos arquivos que dependem de tempo); cancelamento; início duplicado com o mesmo id. Arquivos de workflow rodam em série. O primeiro uso baixa o servidor de teste, daí o timeout longo no `beforeAll`.

A lógica de negócio não é testada aqui: fica nas activities e no domínio, com teste de integração comum.

## 6. Política em tabela

```ts
// packages/domain/src/modules/policy/can-post.unit.test.ts
// fails if: canPost allows someone who is not a member
const cases = [
  { name: "active member",      actor: member,   want: true  },
  { name: "non-member",         actor: outsider, want: false },
] as const;

it.each(cases)("canPost: $name", ({ actor, want }) => {
  expect(canPost(actor, room)).toBe(want);
});
```

As linhas são exemplos de forma. Os casos e os valores esperados vêm da issue.

## 7. Playwright com duas pessoas

```ts
test("two people see the same message in the same order", async ({ browser }) => {
  const alice = await browser.newContext({ storageState: await sessionOf("alice") });
  const bob = await browser.newContext({ storageState: await sessionOf("bob") });
  const a = await alice.newPage();
  const b = await bob.newPage();
  await a.goto(roomUrl); await b.goto(roomUrl);

  await a.getByRole("textbox", { name: "Message" }).fill("oi");
  await a.keyboard.press("Enter");

  await expect(b.getByText("oi")).toBeVisible();          // an assertion that waits, not isVisible()
});
```

Os dados da jornada são criados pela API antes do teste, não pela interface. A pilha é a real; só o provedor de modelos e o de identidade são trocados por fakes, por configuração que não pode ser ligada em produção. Não intercepte chamadas da API no navegador: deixa de ser fim a fim.
