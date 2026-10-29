import type { Page, Request, Response } from "@playwright/test";
import { ProblemCode } from "../../packages/contracts/src/index.ts";

type Reading = {
  state: "pending" | "finished" | "request_failed";
  status: number | null;
  requestId: string | null;
  body: unknown;
  response?: Response;
  read?: Promise<void> | undefined;
};

const uuid = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

function safeBody(body: unknown): unknown {
  if (typeof body !== "object" || body === null) return {};
  const code = ProblemCode.safeParse("code" in body ? body.code : undefined);
  if (code.success) return { code: code.data };
  return "type" in body && body.type === "member.added" && "seq" in body && Number.isSafeInteger(body.seq)
    ? { type: "member.added", seq: body.seq }
    : {};
}

/** Observe before the click: an empty list is evidence that no add reached the browser's network layer. */
export function observeMemberAdds(page: Page, roomId: string) {
  const requests = new Map<Request, Reading>();
  const start = (request: Request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === `/api/rooms/${roomId}/members`)
      requests.set(request, { state: "pending", status: null, requestId: null, body: { unavailable: true } });
  };
  const answer = (response: Response) => {
    const reading = requests.get(response.request());
    if (!reading) return;
    reading.response = response;
    reading.status = response.status();
    const id = response.headers()["x-request-id"];
    reading.requestId = uuid(id) ? id : null;
  };
  const finish = (request: Request) => {
    const reading = requests.get(request);
    if (!reading) return;
    reading.state = "finished";
    // A response event alone does not guarantee a complete body. Never wait on a pending response in report().
    reading.read = reading.response?.json().then(
      (body: unknown) => {
        reading.body = safeBody(body);
      },
      () => {
        reading.body = { unavailable: true };
      },
    );
  };
  const fail = (request: Request) => {
    const reading = requests.get(request);
    if (reading) reading.state = "request_failed";
  };
  page.on("request", start);
  page.on("response", answer);
  page.on("requestfinished", finish);
  page.on("requestfailed", fail);
  return {
    async report(apiLog: string) {
      await Promise.all([...requests.values()].map((reading) => reading.read));
      const ids = new Set([...requests.values()].map((reading) => reading.requestId).filter(Boolean));
      const api = apiLog.split("\n").flatMap((line) => {
        let entry: Record<string, unknown>;
        try {
          entry = JSON.parse(line);
        } catch {
          return [];
        }
        if (!entry || !ids.has(String(entry.requestId))) return [];
        return [
          {
            requestId: entry.requestId,
            method: entry.method,
            path: entry.path,
            status: entry.status,
            durationMs: entry.durationMs,
          },
        ];
      });
      const dialog = page.getByRole("dialog", { name: "Add people", exact: true });
      const state = await dialog.evaluateAll((elements) => {
        const element = elements[0];
        const submit = Array.from(element?.querySelectorAll("button") ?? []).find((button) =>
          /^Add (\d+ members?|members)$/.test(button.textContent?.trim() ?? ""),
        );
        return {
          open: element !== undefined,
          submitting: Boolean(element?.querySelector('[role="status"]')),
          hasError: Boolean(element?.querySelector('[role="alert"]')),
          selected: element?.querySelectorAll('input[type="checkbox"]:checked').length ?? 0,
          submitDisabled: submit?.disabled ?? null,
        };
      });
      return {
        dialog: state,
        requests: [...requests.values()].map(({ state, status, requestId, body }) => ({
          state,
          status,
          requestId,
          body,
        })),
        api,
      };
    },
    dispose() {
      page.off("request", start);
      page.off("response", answer);
      page.off("requestfinished", finish);
      page.off("requestfailed", fail);
    },
  };
}

export async function withMemberAddDiagnostics(
  page: Page,
  roomId: string,
  action: () => Promise<void>,
  apiLog: () => Promise<string>,
  attach: (report: unknown) => Promise<void>,
) {
  const observer = observeMemberAdds(page, roomId);
  try {
    await action();
  } catch (error) {
    // Diagnostics must not replace the original failure when the page or stack has already closed.
    await (async () => attach(await observer.report(await apiLog())))().catch(() => undefined);
    throw error;
  } finally {
    observer.dispose();
  }
}
