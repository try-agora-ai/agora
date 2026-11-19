import type { WorkspaceRunsResponse } from "@agora/contracts";
import { render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { RunDetail } from "./run-detail.tsx";

type Run = WorkspaceRunsResponse["runs"][number];

const run = (n: number, overrides: Partial<Run> = {}): Run => ({
  id: `run_0199e5c2-7f3a-7b4c-8d5e-6f708192a4${String(n).padStart(2, "0")}`,
  roomId: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1",
  roomName: "Product launch",
  agentId: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1",
  agentName: "Atlas",
  agentVersion: 3,
  model: "gpt-4.1",
  requestedBy: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6",
  requesterName: "Bruno Lima",
  status: "done",
  outcome: "posted",
  modelFailureReason: null,
  createdAt: "2026-10-16T14:01:58.000Z",
  startedAt: "2026-10-16T14:01:58.000Z",
  finishedAt: "2026-10-16T14:03:10.000Z",
  durationMs: 72_000,
  activeMs: 60_000,
  steps: 7,
  inputTokens: 31_000,
  outputTokens: 2_400,
  costMicroUsd: 81_200,
  retryOf: null,
  retriedBy: null,
  gate: { decision: "released", redoCount: 0 },
  waitingForAccount: false,
  checker: "flagged",
  ...overrides,
});

// fails if: in the moment a second run opens, before its detail starts loading, the Sheet shows the detail of the run
// opened before: its requester, its cost or the checker's score
it("the detail loaded for another run is never shown as the open run's", () => {
  const atlas = run(1);
  const echo = run(2, { agentName: "Echo", requesterName: "Elisa Prado", costMicroUsd: 1_900 });
  const atlasDetail = {
    run: atlas,
    gate: [{ decision: "released" as const, reason: null, at: "2026-10-16T14:02:26.000Z" }],
    checker: { verdict: "flagged" as const, score: 0.91, failure: null, at: "2026-10-16T14:02:28.000Z" },
  };

  render(<RunDetail run={echo} decisions={{ kind: "loaded", detail: atlasDetail }} onClose={() => undefined} />);

  const sheet = screen.getByRole("dialog");
  expect(sheet).toHaveAccessibleName("Echo");
  const facts = [...sheet.querySelectorAll("dt, dd")].map((cell) => cell.textContent);
  expect([facts[1], facts.at(-1)]).toEqual(["Elisa Prado", "$0.0019"]);
  expect(within(sheet).queryByText("Score 0.91")).toBeNull();
});

// fails if: the detail of a run that waits for its requester's account says it awaits an approval (#626 review, N5)
it("the detail of a run waiting for an account says so", () => {
  const waiting = run(1, { status: "awaiting_approval", outcome: null, waitingForAccount: true });

  render(<RunDetail run={waiting} decisions={{ kind: "loading" }} onClose={() => undefined} />);

  expect(within(screen.getByRole("dialog")).getByText("Waiting for an account")).toBeVisible();
  expect(screen.queryByText("Awaiting approval")).toBeNull();
});
