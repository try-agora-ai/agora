import type { RunRequest } from "@agora/contracts";
import type { RetrievedSource } from "@agora/domain";
import { expect, it } from "vitest";
import { cancelledReplyArgs, replyForPost } from "./reply-transport.ts";

const request: RunRequest = {
  runId: "run-id",
  roomId: "room-id",
  agentId: "agent-id",
  workspaceId: "workspace-id",
  requestedBy: "person-id",
  role: "member",
};

// fails if: a normal Room changes its activity payload, or a personal reply loses its opaque reference
it("posting preserves the existing Room payload and adds only a reference for personal replies", () => {
  expect(replyForPost({ text: "Shared answer" }, 7)).toStrictEqual({
    text: "Shared answer",
    sources: [],
    permissionsVersion: 7,
  });
  expect(replyForPost({ text: "", replyId: "private-reference" }, 9)).toStrictEqual({
    text: "",
    sources: [],
    permissionsVersion: 9,
    replyId: "private-reference",
  });
  const source: RetrievedSource = {
    ref: "ref",
    sourceKind: "notion",
    title: "Plan",
    sourceUrl: null,
    fileId: null,
    snippet: "Friday",
    documentId: "plan",
    dataSourceId: "source-id",
    parents: ["plan"],
  };
  expect(replyForPost({ text: "Friday :cite[ref]", sources: [source] }, 3)).toStrictEqual({
    text: "Friday :cite[ref]",
    sources: [source],
    permissionsVersion: 3,
  });
});

// fails if: cancellation changes historical argument counts or drops a personal reply's reference/version
it("cancellation preserves historical argument counts and passes the personal reference as the fourth argument", () => {
  expect(cancelledReplyArgs(request, "Old partial", undefined, undefined)).toStrictEqual([request, "Old partial"]);
  expect(cancelledReplyArgs(request, "Room partial", 7, undefined)).toStrictEqual([request, "Room partial", 7]);
  expect(cancelledReplyArgs(request, "", 9, "private-reference")).toStrictEqual([request, "", 9, "private-reference"]);
});
