import { ConnectorsContract, toPublicId } from "@agora/contracts";
import { errorFields, type Logger } from "@agora/domain/logger";
import type { IndexingAllowance } from "../ports/indexing-allowance.ts";

export type HttpIndexingAllowanceOptions = { url: string; token: string; timeoutMs: number; logger: Logger };

/**
 * ADR-0159 (#1350): the API's answer to whether a workspace may index more, with the token the API sends the
 * Connectors, sent back. Without `options`, the API's address is not configured and every workspace may.
 *
 * An API that does not answer, or answers out of the contract, lets the document through: the limit is already up to a
 * day late (ADR-0147), and the billing must not stop the Library. It is logged, so a long outage shows.
 */
export function createHttpIndexingAllowance(options: HttpIndexingAllowanceOptions | undefined): IndexingAllowance {
  const base = options?.url.replace(/\/+$/, "");
  return {
    async allows(workspaceId) {
      if (options === undefined) return true;
      const workspace = toPublicId("workspace", workspaceId);
      try {
        const response = await fetch(`${base}/internal/connectors/workspaces/${workspace}/indexing`, {
          headers: { authorization: `Bearer ${options.token}` },
          signal: AbortSignal.timeout(options.timeoutMs),
        });
        const answer = ConnectorsContract.IndexingResponse.safeParse(await response.json().catch(() => null));
        if (response.ok && answer.success) return answer.data.allowed;
        options.logger.warn("indexing allowance unanswered", { workspaceId: workspace, status: response.status });
      } catch (error) {
        options.logger.warn("indexing allowance unanswered", { workspaceId: workspace, ...errorFields(error) });
      }
      return true;
    },
  };
}
