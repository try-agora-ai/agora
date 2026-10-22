import { databaseNodeId, pageNodeId } from "../notion/parents.ts";
import { routeOf } from "./shape.ts";
import type { NotionWriter } from "./writers.ts";

// #260: the writer of the test content on the real Notion, with the token of an internal integration of the test
// workspace that may read, insert and update content, shared only with the proof's page (docs/real-sources-proof.md).
// The Ágora's own integration only reads; it never writes here. Each run writes under the proof's page a page of its
// own, with a child page and a database with a row, and puts that page in the trash at its end.

const MIN_INTERVAL_MS = 350;
const MAX_RATE_LIMIT_WAITS = 5;
const TIMEOUT_MS = 30_000;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const text = (content: string) => [{ type: "text", text: { content } }];
const block = (type: string, content: string) => ({ object: "block", type, [type]: { rich_text: text(content) } });

export function createNotionWriter(options: {
  url: string;
  version: string;
  token: string;
  rootPageId: string;
}): NotionWriter {
  const base = options.url.replace(/\/+$/, "");
  let nextSlot = 0;
  let runPageId: string | undefined;

  async function call(method: "POST" | "PATCH", path: string, body: unknown): Promise<Record<string, unknown>> {
    for (let waits = 0; ; waits++) {
      const wait = nextSlot - Date.now();
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      nextSlot = Date.now() + MIN_INTERVAL_MS;
      const response = await fetch(`${base}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${options.token}`,
          "notion-version": options.version,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const json: unknown = await response.json().catch(() => null);
      const answer = isRecord(json) ? json : {};
      if (response.ok) return answer;
      if (response.status === 429 && waits < MAX_RATE_LIMIT_WAITS) {
        const seconds = Number(response.headers.get("retry-after") ?? 1);
        await new Promise((resolve) => setTimeout(resolve, (Number.isFinite(seconds) ? seconds : 1) * 1000));
        continue;
      }
      // By route, status and Notion's code: neither the token nor an id goes to the report.
      const code = typeof answer.code === "string" ? answer.code : "no code";
      throw new Error(`Notion refused the writer's ${routeOf(method, path)}: ${response.status} ${code}`);
    }
  }

  const idOf = (answer: Record<string, unknown>) => {
    if (typeof answer.id !== "string") throw new Error("Notion answered the writer without an id");
    return answer.id;
  };

  async function createPage(parentPageId: string, title: string, children: unknown[]): Promise<string> {
    return idOf(
      await call("POST", "/v1/pages", {
        parent: { type: "page_id", page_id: parentPageId },
        properties: { title: { title: text(title) } },
        children,
      }),
    );
  }

  return {
    async setUp(runId) {
      const name = `agora-proof-${runId}`;
      runPageId = await createPage(options.rootPageId, name, [
        block("heading_1", "Agora proof"),
        block("paragraph", "Written by the proof of the connectors (#260); it goes to the trash at the run's end."),
        block("bulleted_list_item", "A list item"),
      ]);
      const editPageId = await createPage(runPageId, `${name} child`, [block("paragraph", "A child page")]);
      const database = await call("POST", "/v1/databases", {
        parent: { type: "page_id", page_id: runPageId },
        title: text(`${name} database`),
        initial_data_source: { properties: { Name: { title: {} }, Notes: { rich_text: {} } } },
      });
      const tables = Array.isArray(database.data_sources) ? database.data_sources : [];
      const table: unknown = tables[0];
      const dataSourceId =
        typeof table === "object" && table !== null && "id" in table && typeof table.id === "string" ? table.id : "";
      if (dataSourceId === "") throw new Error("Notion created the writer's database without a table");
      const rowId = idOf(
        await call("POST", "/v1/pages", {
          parent: { type: "data_source_id", data_source_id: dataSourceId },
          properties: { Name: { title: text(`${name} row`) }, Notes: { rich_text: text("A note") } },
        }),
      );
      const databaseId = idOf(database);
      return {
        rootPageId: options.rootPageId,
        parentPageId: runPageId,
        editPageId,
        databaseId,
        dataSourceId,
        rowId,
        expected: [
          pageNodeId(options.rootPageId),
          pageNodeId(runPageId),
          pageNodeId(editPageId),
          databaseNodeId(databaseId),
          pageNodeId(rowId),
        ],
      };
    },
    async writeText(pageId, marker) {
      await call("PATCH", `/v1/blocks/${pageId}/children`, { children: [block("paragraph", marker)] });
    },
    createPage: (parentPageId, marker) => createPage(parentPageId, marker, [block("paragraph", marker)]),
    async createRow(dataSourceId, marker) {
      return idOf(
        await call("POST", "/v1/pages", {
          parent: { type: "data_source_id", data_source_id: dataSourceId },
          properties: { Name: { title: text(marker) } },
        }),
      );
    },
    async trash(pageId) {
      await call("PATCH", `/v1/pages/${pageId}`, { in_trash: true });
    },
    async tearDown() {
      // What is under the run's page goes to the trash with it.
      if (runPageId !== undefined) await call("PATCH", `/v1/pages/${runPageId}`, { in_trash: true });
    },
  };
}
