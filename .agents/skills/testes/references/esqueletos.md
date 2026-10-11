# Esqueletos de teste

Trechos **ilustrativos**: o repositório ainda não tem código e nada aqui foi compilado. Troque cada um por um ponteiro para o arquivo real assim que ele existir.

Sumário: 1. Setup global do banco · 2. `makeTestDeps` · 3. Corrida com ordem forçada · 4. SSE · 5. Workflow do Temporal · 6. Política em tabela · 7. Playwright com duas pessoas

## 1. Setup global do banco

Roda uma vez por execução, no processo principal do Vitest. Cria um banco modelo com as migrations reais e copia um banco por worker.

```ts
// tests/global-setup.ts
export default async function setup(project: TestProject) {
  const adminUrl = process.env.TEST_DATABASE_ADMIN_URL;
  if (!adminUrl) throw new Error("TEST_DATABASE_ADMIN_URL ausente. Rode: docker compose up -d postgres redis");

  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    for (const name of [TEMPLATE_DB, ...workerIds().map(workerDb)]) {
      await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);   // nomes são constantes
    }
    await admin.query(`CREATE DATABASE ${TEMPLATE_DB}`);
    await applyMigrations(urlFor(adminUrl, TEMPLATE_DB));                  // abre e fecha a própria conexão
    for (const id of workerIds()) {
      await admin.query(`CREATE DATABASE ${workerDb(id)} TEMPLATE ${TEMPLATE_DB}`);
    }
  } finally {
    await admin.end();
  }
  project.provide("dbUrlBase", baseUrl(adminUrl));                         // lido no worker com inject()
}
```

Conta a fazer: workers × `max` do pool precisa caber no `max_connections` do Postgres de teste.

## 2. `makeTestDeps`

```ts
// packages/domain/src/testing/deps.ts
export function makeTestDeps(overrides: Partial<Deps> = {}): Deps & TestHandles {
  return {
    db: drizzle({ client: pool, schema }),
    redis: createRedis({ url: process.env.TEST_REDIS_URL, keyPrefix: redisPrefix }),
    clock: fakeClock("2026-01-01T00:00:00Z"),
    ids: sequentialIds(),
    logger: silentLogger(),
    identity: new FakeIdentityProvider(),
    agentRuntime: new FakeAgentRuntime(),
    mailer: new FakeMailer(),
    ...overrides,
  };
}
```

Factories ficam em `testing/factories/`, uma por entidade, com padrões válidos. Passam pelo caso de uso real quando ele existe; inserção direta só para um estado que nenhum caso de uso produz. Valores únicos vêm de contador, não de aleatório. Cenários que se repetem ganham nome: `scenario.room(deps, { members: ["alice", "bob"] })`.

## 3. Corrida com ordem forçada

Quando o teste precisa que A aconteça antes de B, a barreira é algo que o sistema mostra, não um tempo de espera.

```ts
it("o segundo escritor espera o primeiro e recebe o seq seguinte", async () => {
  const deps = makeTestDeps();
  const { auth, room } = await scenario.room(deps);

  const holder = await pool.connect();
  await holder.query("BEGIN");
  await lockRoom(holder, room.id);                       // o mesmo helper de lock que a produção usa

  const pending = appendEvent(deps, auth, newMessage(room.id, "evt_a"));   // sem await
  await expect.poll(() => countLockWaiters(pool), { timeout: 2_000, interval: 10 }).toBe(1);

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
it("reconexão com Last-Event-ID entrega só o que falta, em ordem", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { room, alice, auth } = await scenario.room(deps, { members: ["alice"] });
  for (const n of [1, 2, 3, 4, 5]) await appendEvent(deps, auth, newMessage(room.id, `evt_${n}`));

  const res = await app.request(`/rooms/${room.id}/events/stream`, {
    headers: { ...deps.identity.sessionFor(alice), "Last-Event-ID": "3" },
  });
  expect(res.headers.get("content-type")).toContain("text/event-stream");

  const events = await readSse(res, { take: 2, timeoutMs: 2_000 });   // lê N eventos e cancela o leitor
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

it("posta a resposta uma única vez depois de gerar", async () => {
  const calls: string[] = [];
  const activities: Activities = {                         // tipado com as activities reais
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

  expect(calls).toEqual(["generate", "post"]);            // aqui a ordem é o contrato do workflow
});
```

Casos por workflow: caminho feliz; activity que falha e é repetida; erro que não deve ser repetido; tempo limite (use o ambiente com salto de tempo só nos arquivos que dependem de tempo); cancelamento; início duplicado com o mesmo id. Arquivos de workflow rodam em série. O primeiro uso baixa o servidor de teste, daí o timeout longo no `beforeAll`.

A lógica de negócio não é testada aqui: fica nas activities e no domínio, com teste de integração comum.

## 6. Política em tabela

```ts
// packages/domain/src/policy/can-post.unit.test.ts
// falha se: canPost liberar quem não é membro
const cases = [
  { name: "membro ativo",       actor: member,   want: true  },
  { name: "não membro",         actor: outsider, want: false },
] as const;

it.each(cases)("canPost: $name", ({ actor, want }) => {
  expect(canPost(actor, room)).toBe(want);
});
```

As linhas são exemplos de forma. Os casos e os valores esperados vêm da issue.

## 7. Playwright com duas pessoas

```ts
test("duas pessoas veem a mesma mensagem na mesma ordem", async ({ browser }) => {
  const alice = await browser.newContext({ storageState: await sessionOf("alice") });
  const bob = await browser.newContext({ storageState: await sessionOf("bob") });
  const a = await alice.newPage();
  const b = await bob.newPage();
  await a.goto(roomUrl); await b.goto(roomUrl);

  await a.getByRole("textbox", { name: "Message" }).fill("oi");
  await a.keyboard.press("Enter");

  await expect(b.getByText("oi")).toBeVisible();          // asserção que espera, não isVisible()
});
```

Os dados da jornada são criados pela API antes do teste, não pela interface. A pilha é a real; só o provedor de modelos e o de identidade são trocados por fakes, por configuração que não pode ser ligada em produção. Não intercepte chamadas da API no navegador: deixa de ser fim a fim.
