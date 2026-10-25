import { createJsonLogger } from "@agora/domain/logger";
import { createHttpCoreClient } from "../adapters/http-core-client.ts";
import { createHttpDriveApi } from "../adapters/http-drive-api.ts";
import { createHttpNotionApi } from "../adapters/http-notion-api.ts";
import { FakeCore } from "../testing/fake-core.ts";
import { NOTION_VERSION } from "../testing/fake-notion.ts";
import { Checklist } from "./checklist.ts";
import { driveScenario } from "./drive-scenario.ts";
import { refreshGoogleToken } from "./google-token.ts";
import { notionScenario } from "./notion-scenario.ts";
import { RecordingProxy } from "./recording-proxy.ts";
import type { Secrets } from "./secrets.ts";
import { compareShapes, knownNames, type ShapeComparison, type Shapes } from "./shape.ts";
import type { DriveWriter, NotionWriter } from "./writers.ts";

// #260: the proof that the fakes tell the truth. The same steps run on the real services and on the fakes, through the
// Connectors' own adapters and reading code, each call through a proxy that keeps the shape of the answer: the checks
// say whether the real services behave as the sync expects, and the comparison whether the fakes answer as they do.

/** One side of the proof: where its services answer, the credentials the Ágora reads them with, and its writers. */
export type ProofSide = {
  notion: { url: string; token: string; minIntervalMs: number; writer: NotionWriter };
  google: {
    tokenUrl: string;
    client: { id: string; secret: string };
    refreshToken: string;
    driveUrl: string;
    sheetsUrl: string;
    minIntervalMs: { drive: number; sheets: number };
    writer: DriveWriter;
  };
  /**
   * Every secret of the side, the ones above, the writers' and the tokens obtained while it runs, each registered
   * where it is obtained: a check's problem tells none of them.
   */
  secrets: Secrets;
};

export type Step = "renewal" | "load" | "edit" | "create" | "delete";

/** One thing the proof looked at; `problem` is told without a value of the accounts. */
export type Check = { step: Step; name: string; ok: boolean; problem?: string };

export type ProofResult = {
  ok: boolean;
  /** By source; `known` the names of fields its fakes answered, the only ones the report tells (`knownNames`). */
  sources: { name: string; checks: Check[]; comparison: ShapeComparison; known: string[] }[];
};

/**
 * How long to wait for what the real services show later than they write: Notion's search and Drive's changes. A check
 * is looked at up to `attempts` times, `waitMs` apart.
 */
export type Poll = { attempts: number; waitMs: number };

type Options = { runId: string; poll: Poll };

// Notion's `properties` are keyed by the names of a database's columns: the account's own words (`shapeOf`).
const NOTION_MAPS = ["properties"];
const RENEWAL = "Google renews the access token";
// The token the fake Core, which only extracts the text of the Drive files read, takes from the proof.
const CORE_TOKEN = "token-of-the-proof-at-the-fake-core-0000";
// A token no service takes: how each one refuses it is what puts a connector in needs_reconnecting (#255).
const REFUSED_TOKEN = "a-token-the-proof-knows-is-refused";
const TIMEOUT_MS = 30_000;
// A wait of a 429 the proof sleeps itself: it holds no activity, so it may wait as Notion and Google ask.
const MAX_INLINE_WAIT_MS = 60_000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The shapes of two proxies of one source as one: Drive's and Sheets' routes. */
function merged(...proxies: RecordingProxy[]): Shapes {
  const shapes: Shapes = new Map();
  for (const proxy of proxies) {
    for (const [route, entries] of proxy.shapes) shapes.set(route, new Set([...(shapes.get(route) ?? []), ...entries]));
  }
  return shapes;
}

/** The steps on one side, and the shapes of what its services answered, by source. */
async function runSide(side: ProofSide, core: FakeCore, options: Options) {
  const tokenUrl = new URL(side.google.tokenUrl);
  const proxies = {
    token: await new RecordingProxy({ target: tokenUrl.origin, maps: [] }).start(),
    notion: await new RecordingProxy({ target: side.notion.url, maps: NOTION_MAPS }).start(),
    drive: await new RecordingProxy({ target: side.google.driveUrl, maps: [] }).start(),
    sheets: await new RecordingProxy({ target: side.google.sheetsUrl, maps: [] }).start(),
  };
  const { secrets } = side;
  const checks = { token: new Checklist(secrets), notion: new Checklist(secrets), drive: new Checklist(secrets) };
  try {
    const notion = (token: string) =>
      createHttpNotionApi({
        url: proxies.notion.url,
        version: NOTION_VERSION,
        token,
        minIntervalMs: side.notion.minIntervalMs,
        maxRateLimitWaits: 5,
        maxInlineWaitMs: MAX_INLINE_WAIT_MS,
        timeoutMs: TIMEOUT_MS,
        now: Date.now,
        sleep,
        recordCall: () => undefined,
        // The proof reads no connector's sync: there is no removal to stop at.
        beforeEachCall: () => Promise.resolve(),
      });
    try {
      await notionScenario(notion(side.notion.token), side.notion.writer, checks.notion, {
        ...options,
        refused: notion(REFUSED_TOKEN),
      });
    } finally {
      await checks.notion.check("delete", "the writer takes the test content away", async () => {
        await side.notion.writer.tearDown();
        return true;
      });
    }

    const renewed = await refreshGoogleToken({
      url: `${proxies.token.url}${tokenUrl.pathname}`,
      client: side.google.client,
      refreshToken: side.google.refreshToken,
      secrets,
    });
    const problem = renewed.ok ? undefined : renewed.problem;
    await checks.token.check("renewal", RENEWAL, async () => problem ?? true);
    if (!renewed.ok) {
      // Without a token Drive is not read: the renewal's failure is told with Drive's checks too.
      await checks.drive.check("load", RENEWAL, async () => renewed.problem);
    } else {
      const drive = (token: string) =>
        createHttpDriveApi({
          driveUrl: proxies.drive.url,
          sheetsUrl: proxies.sheets.url,
          token,
          minIntervalMs: side.google.minIntervalMs,
          maxRateLimitWaits: 5,
          maxInlineWaitMs: MAX_INLINE_WAIT_MS,
          timeoutMs: TIMEOUT_MS,
          now: Date.now,
          sleep,
          recordCall: () => undefined,
          // The proof reads no connector's sync: there is no removal to stop at.
          beforeEachCall: () => Promise.resolve(),
        });
      const deps = {
        core: createHttpCoreClient({ url: core.url, token: CORE_TOKEN, timeoutMs: TIMEOUT_MS }),
        logger: createJsonLogger({ level: "error", write: () => undefined }),
      };
      try {
        await driveScenario(drive(renewed.accessToken), side.google.writer, deps, checks.drive, {
          ...options,
          refused: drive(REFUSED_TOKEN),
        });
      } finally {
        await checks.drive.check("delete", "the writer takes the test content away", async () => {
          await side.google.writer.tearDown();
          return true;
        });
      }
    }
    return {
      checks,
      shapes: {
        token: proxies.token.shapes,
        notion: proxies.notion.shapes,
        drive: merged(proxies.drive, proxies.sheets),
      },
    };
  } finally {
    await Promise.all(Object.values(proxies).map((proxy) => proxy.close()));
  }
}

/**
 * Runs the proof on both sides. It passes when every check of the real side passes and the real services answered
 * nothing the fakes never answered. A check that fails on the recorded side is a fake that broke: it is told too.
 */
export async function runProof(options: Options & { real: ProofSide; recorded: ProofSide }): Promise<ProofResult> {
  const core = await new FakeCore({ token: CORE_TOKEN, readsFiles: true }).start();
  try {
    const real = await runSide(options.real, core, options);
    const recorded = await runSide(options.recorded, core, options);
    const source = (name: string, key: "token" | "notion" | "drive") => ({
      name,
      checks: [
        ...real.checks[key].checks,
        ...recorded.checks[key].checks
          .filter((check) => !check.ok)
          .map((check) => ({ ...check, name: `on the fakes: ${check.name}` })),
      ],
      comparison: compareShapes(real.shapes[key], recorded.shapes[key]),
      known: knownNames(recorded.shapes[key]),
    });
    const sources = [source("Google token", "token"), source("Notion", "notion"), source("Google Drive", "drive")];
    const ok = sources.every((each) => each.comparison.ok && each.checks.every((check) => check.ok));
    return { ok, sources };
  } finally {
    await core.close();
  }
}
