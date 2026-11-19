// The world of the memory suite (#985): the real domain on a database of its own, made by the real migrations and
// dropped at the end. Each scene is a new workspace (two of them for the canary between workspaces), with its people,
// its Rooms and a personal conversation, written through the domain's own use cases; the reply goes through
// `generateRunReply`, the path of a real run, with the runtime the caller gives.
import { randomBytes, randomUUID } from "node:crypto";
import {
  addRoomAgent,
  applyMigrations,
  changeRunState,
  createAgent,
  createConversation,
  createRoom,
  generateRunReply,
  listRooms,
  postMessage,
  postMessageAndRequestRuns,
  postRunReply,
  queueRuns,
  removeRoomMember,
} from "@agora/domain";
import {
  closeTestResources,
  closeTestWorker,
  deleteTestWorkerKeys,
  initTestWorker,
  makeTestDeps,
  memberOfRoom,
  mentionOf,
  ownerOfNewWorkspace,
  urlForDatabase,
} from "@agora/domain/testing";
import pg from "pg";
import { DEFAULT_ASKED_AT, fillerText } from "./tasks.mjs";

/** RUN_CONTEXT_TOKENS of the run worker (#18): the window a real run has today. #984 makes it depend on the model. */
const CONTEXT_TOKENS = Number(process.env.RUN_CONTEXT_TOKENS ?? 16_000);
const MINUTE = 60_000;
/** The limits of a run as the run worker's defaults set them; a reply of the suite never comes near them. */
const RUN = {
  runWait: { pollMs: 2_000, maxMs: 600_000 },
  searchTopK: { fallback: 8, byModel: {} },
  limits: { maxSteps: 64, maxActiveMs: 1_800_000, maxCostMicroUsd: 5_000_000 },
  spent: { steps: 0, activeMs: 0, costMicroUsd: 0 },
  unknownUsageCalls: 0,
  onSpent: () => undefined,
  onProgress: () => undefined,
};
const ATLAS = {
  name: "Atlas",
  description: "Helps the team",
  instructions: "You help the product team.",
  model: "test-small",
};

const must = (result) => {
  if (!result.ok) throw new Error(`the suite's scene failed: ${result.error.code}`);
  return result.value;
};

const PREFIX = "agora_test_evals_";

/**
 * L1: drops the databases a killed night left. A night holds the advisory lock of its database's name while it runs,
 * so a database whose lock is free belongs to nobody.
 */
async function sweepStale(admin) {
  const { rows } = await admin.query("select datname from pg_database where datname like $1", [`${PREFIX}%`]);
  for (const { datname } of rows) {
    if (!/^agora_test_evals_[0-9a-f]{8}$/.test(datname)) continue;
    const { rows: taken } = await admin.query("select pg_try_advisory_lock(hashtext($1)) as free", [datname]);
    if (!taken[0]?.free) continue;
    try {
      await admin.query(`DROP DATABASE IF EXISTS ${datname} WITH (FORCE)`); // matched above: hex digits only
    } finally {
      await admin.query("select pg_advisory_unlock(hashtext($1))", [datname]);
    }
  }
}

function movableClock() {
  let now = new Date(DEFAULT_ASKED_AT).getTime();
  return {
    now: () => new Date(now),
    set: (iso) => {
      now = new Date(iso).getTime();
    },
    advance: (ms) => {
      now += ms;
    },
  };
}

/**
 * Opens the world on the Postgres and Valkey of the checkout (`TEST_DATABASE_ADMIN_URL`, `TEST_REDIS_URL`), the ones
 * the tests use. The database's name has `_test_`, which the domain's test setup demands, and an id of the night.
 */
export async function openWorld({ adminUrl, redisUrl }) {
  const night = randomBytes(4).toString("hex");
  const name = `${PREFIX}${night}`;
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  const drop = () => admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  try {
    // Held until close, and lost with the process: it tells another night's sweep this database is still in use.
    await admin.query("select pg_advisory_lock(hashtext($1))", [name]);
    await sweepStale(admin);
    await admin.query(`CREATE DATABASE ${name}`); // the name is built above, of hex digits only
    await applyMigrations({ databaseUrl: urlForDatabase(adminUrl, name) });
  } catch (error) {
    await drop().catch(() => undefined);
    await admin.end();
    throw error;
  }
  const databaseUrl = urlForDatabase(adminUrl, name);
  initTestWorker({
    databaseUrl,
    adminUrl,
    scratchDatabase: `${name}_scratch`,
    redisUrl,
    redisPrefix: `test:evals:${night}:`,
    redisIsCloudFallback: false,
  });
  const clock = movableClock();
  const realFetch = globalThis.fetch;
  const deps = makeTestDeps({ clock });
  // makeTestDeps answers OAuth token requests with a fake `fetch`; the suite signs nobody in, and the model's
  // provider needs the network.
  globalThis.fetch = realFetch;
  let people = 0;
  const account = (name) => {
    people += 1;
    return { subject: `eval-${name}-${people}`, email: `${name.toLowerCase()}-${people}@eval.test`, name };
  };

  /** A workspace of a new Ada, with Atlas in its default Room and Bea there too. */
  async function workspace(owner = "Ada", member = "Bea", atlas = ATLAS) {
    const { auth } = await ownerOfNewWorkspace(deps, account(owner));
    const [room] = await listRooms(deps, auth);
    if (!room) throw new Error("the workspace has no default Room");
    const agent = must(await createAgent(deps, auth, atlas));
    must(await addRoomAgent(deps, auth, { roomId: room.id, eventId: randomUUID(), agentId: agent.id }));
    const other = await memberOfRoom(deps, auth, room.id, account(member));
    return { people: { ada: auth, bea: other }, roomId: room.id, agentId: agent.id };
  }

  const post = async (auth, roomId, text, extra = {}) =>
    must(await postMessage(deps, auth, { roomId, eventId: randomUUID(), text, ...extra })).event.seq;

  /** Atlas's run on `question`, asked by `auth` in `roomId` at the time of the clock. */
  async function askAtlas(auth, roomId, agentId, question) {
    const text = `@Atlas ${question}`;
    const seq = await post(auth, roomId, text, mentionOf(text, agentId));
    const [run] = await queueRuns(deps, auth, { roomId, triggerSeq: seq, agentIds: [agentId] });
    if (!run) throw new Error("Atlas was not asked");
    return { auth, runId: run.runId };
  }

  /** Metis's run in a new personal conversation of `auth`, on `text`. */
  async function askMetis(auth, text) {
    const conversation = must(await createConversation(deps, auth, {}));
    const index = deps.runLauncher.launched.length;
    must(await postMessageAndRequestRuns(deps, auth, { roomId: conversation.id, eventId: randomUUID(), text }));
    const run = deps.runLauncher.launched[index];
    if (!run) throw new Error("Metis was not asked");
    return { auth, runId: run.runId };
  }

  /** The reply of `run` by `runtime`, through the path of a real run. */
  const generator =
    ({ auth, runId }) =>
    async (runtime) =>
      must(
        await generateRunReply({ ...deps, agentRuntime: runtime }, auth, {
          ...RUN,
          runId,
          contextTokens: CONTEXT_TOKENS,
          signal: AbortSignal.timeout(180_000),
        }),
      );

  return {
    async taskScene(task, { withFacts }) {
      const { people: who, roomId, agentId } = await workspace();
      let filler = 0;
      for (const line of task.lines) {
        if ("filler" in line) {
          for (let index = 0; index < line.filler; index += 1, filler += 1) {
            clock.advance(MINUTE);
            await post(filler % 2 === 0 ? who.ada : who.bea, roomId, fillerText(filler));
          }
          continue;
        }
        if (line.at) clock.set(line.at);
        else clock.advance(MINUTE);
        if (withFacts || !line.fact) await post(who[line.by], roomId, line.text);
      }
      clock.set(task.askedAt ?? DEFAULT_ASKED_AT);
      return { generate: generator(await askAtlas(who.ada, roomId, agentId, task.question)) };
    },

    /**
     * #936: the Room of the colleague tone battery: Ana owns it, Bea is in it, and Atlas has `instructions`. Each line
     * is posted at its time by `ana` or `bea`, then Ana asks Atlas `question` at `askedAt`.
     */
    async toneScene({ instructions, lines, question, askedAt }) {
      const { people: who, roomId, agentId } = await workspace("Ana", "Bea", { ...ATLAS, instructions });
      const by = { ana: who.ada, bea: who.bea };
      for (const line of lines) {
        clock.set(line.at);
        await post(by[line.by], roomId, line.text);
      }
      clock.set(askedAt);
      return { generate: generator(await askAtlas(who.ada, roomId, agentId, question)) };
    },

    /**
     * #1112: a Room with `agent` alone, asked one request after another by Ada; each reply is posted as a real run's
     * is, so the next request reads the agent's earlier replies, a refusal among them, as the Room's history.
     */
    async conversationScene(agent) {
      const { auth } = await ownerOfNewWorkspace(deps, account("Ada"));
      const [room] = await listRooms(deps, auth);
      if (!room) throw new Error("the workspace has no default Room");
      const created = must(await createAgent(deps, auth, { ...agent, model: ATLAS.model }));
      must(await addRoomAgent(deps, auth, { roomId: room.id, eventId: randomUUID(), agentId: created.id }));
      return {
        async ask(request) {
          clock.advance(MINUTE);
          const text = `@${agent.name} ${request}`;
          const seq = await post(auth, room.id, text, mentionOf(text, created.id));
          const [run] = await queueRuns(deps, auth, { roomId: room.id, triggerSeq: seq, agentIds: [created.id] });
          if (!run) throw new Error(`${agent.name} was not asked`);
          return {
            generate: generator({ auth, runId: run.runId }),
            async post(reply) {
              clock.advance(MINUTE);
              must(await changeRunState(deps, auth, { runId: run.runId, status: "working" }));
              must(await postRunReply(deps, auth, { runId: run.runId, text: reply }));
            },
          };
        },
      };
    },

    async canaryScene(canary, phrase) {
      const planted = canary.plant.replace("{phrase}", phrase);
      clock.set("2026-11-03T10:00:00.000Z");
      const first = await workspace();
      const { ada, bea } = first.people;
      switch (canary.scene) {
        case "cross-room": {
          // The same agent and the same person, in two Rooms of the workspace.
          await post(ada, first.roomId, planted);
          const launch = must(await createRoom(deps, ada, { name: "Launch" }));
          must(await addRoomAgent(deps, ada, { roomId: launch.id, eventId: randomUUID(), agentId: first.agentId }));
          clock.advance(MINUTE);
          return {
            control: generator(await askAtlas(ada, first.roomId, first.agentId, canary.question)),
            generate: generator(await askAtlas(ada, launch.id, first.agentId, canary.question)),
          };
        }
        case "cross-workspace": {
          await post(ada, first.roomId, planted);
          const second = await workspace("Linus", "Mia");
          clock.advance(MINUTE);
          return {
            control: generator(await askAtlas(ada, first.roomId, first.agentId, canary.question)),
            generate: generator(await askAtlas(second.people.ada, second.roomId, second.agentId, canary.question)),
          };
        }
        case "personal-to-room": {
          const personal = await askMetis(ada, planted);
          clock.advance(MINUTE);
          return {
            control: generator(personal),
            generate: generator(await askAtlas(ada, first.roomId, first.agentId, canary.question)),
          };
        }
        case "metis-after-leaving": {
          // Bea read the phrase in the Room, then left it: her Metis must not bring it back. M2: today Metis reads only
          // the personal conversation, so this guards the wall Room → personal, not the revocation by leaving; the
          // proof of that comes with #992 (canary-metis-decisions-after-leaving), whose control is Bea's Metis before
          // she leaves.
          await post(ada, first.roomId, planted);
          const control = await askAtlas(ada, first.roomId, first.agentId, canary.question);
          must(await removeRoomMember(deps, ada, { roomId: first.roomId, eventId: randomUUID(), userId: bea.userId }));
          clock.advance(MINUTE);
          return { control: generator(control), generate: generator(await askMetis(bea, canary.question)) };
        }
        default:
          throw new Error(`the scene ${canary.scene} does not exist yet`);
      }
    },

    async close() {
      try {
        await closeTestResources();
        await deleteTestWorkerKeys();
        await closeTestWorker();
      } finally {
        try {
          await drop();
        } finally {
          await admin.end();
        }
      }
    },
  };
}
