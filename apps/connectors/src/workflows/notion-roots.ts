import { ActivityFailure, ApplicationFailure, proxyActivities, sleep } from "@temporalio/workflow";
import type { NotionRootsActivities } from "../activities/notion-roots.ts";
import type { RootsReadInput } from "../ports/sync-launcher.ts";

// How many times a read Notion still rate limits waits and reads again before it stops: a read follows the whole
// search again each time, and the dialog keeps the roots of the read before meanwhile.
const MAX_RATE_LIMIT_WAITS = 10;

/**
 * #318: one read of a Notion connector's roots, in the background: Notion's search followed to its end, up to its
 * last page of results, and the roots kept in the Connectors' database for the dialog to list. The workflow carries
 * ids only: no title enters Temporal's history (DEC-053). A wait Notion asks for that the activity does not sleep is
 * slept here, durably, and the read starts over; Notion down is retried with a growing wait; a token refused stops the
 * read, which leaves the roots as they were and the connector needing reconnecting.
 */
export async function notionRootsWorkflow(input: RootsReadInput): Promise<"done" | "superseded" | "error"> {
  const { readNotionRoots } = proxyActivities<NotionRootsActivities>({
    // ~1,000 calls to the search at Notion's ~3 a second, and the parents of pages under a block.
    startToCloseTimeout: "30 minutes",
    retry: { initialInterval: "5 seconds", backoffCoefficient: 2, maximumInterval: "10 minutes", maximumAttempts: 6 },
  });
  // Only writes the Connectors' own database: retried until it does.
  const { failNotionRootsRead } = proxyActivities<NotionRootsActivities>({
    startToCloseTimeout: "30 seconds",
    retry: { maximumInterval: "1 minute" },
  });
  try {
    for (let waits = 0; ; waits++) {
      const read = await readNotionRoots(input);
      if (typeof read !== "object") return read;
      if (waits === MAX_RATE_LIMIT_WAITS) break;
      await sleep(read.waitMs);
    }
    await failNotionRootsRead(input, "notion_rate_limited");
    return "error";
  } catch (error) {
    if (!(error instanceof ActivityFailure)) throw error;
    const errorCode = error.cause instanceof ApplicationFailure && error.cause.type ? error.cause.type : "unknown";
    await failNotionRootsRead(input, errorCode);
    return "error";
  }
}
