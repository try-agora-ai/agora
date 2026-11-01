import { expect, it } from "vitest";
import { ProblemCode } from "./problem.ts";
import { DraftRewriteStyle, RewriteDraftBody, RewriteDraftResponse, StoredDraftRewrite } from "./rooms.ts";
import { DRAFT_REWRITE_WORKFLOW } from "./runs.ts";

// #709 (d), ADR-0084: the shapes of a draft's rewrite, between the web, the API and the Run Worker.

// fails if: a style the composer offers is refused, or one it does not is accepted
it.each([
  ["fix", true],
  ["shorten", true],
  ["formal", true],
  ["poem", false],
])("%s is a style of rewrite: %s", (style, valid) => {
  expect(DraftRewriteStyle.safeParse(style).success).toBe(valid);
});

// fails if: an empty draft, one over the limit, or another field reaches the model; or the reasons are lost
it("a draft to rewrite is its trimmed text, of at most 20,000 characters, and its style", () => {
  const issues = (body: unknown) => {
    const parsed = RewriteDraftBody.safeParse(body);
    return parsed.success ? parsed.data : parsed.error.issues.map((issue) => issue.message);
  };

  expect(issues({ text: "  a draft ", style: "fix" })).toEqual({ text: "a draft", style: "fix" });
  expect(issues({ text: "  ", style: "fix" })).toEqual(["Write something to rewrite."]);
  expect(issues({ text: "a".repeat(20_001), style: "fix" })).toEqual(["Use at most 20,000 characters in a message."]);
  expect(issues({ text: "a".repeat(20_000), style: "fix" })).toEqual({ text: "a".repeat(20_000), style: "fix" });
  expect(RewriteDraftBody.safeParse({ text: "a", style: "fix", model: "x" }).success).toBe(false);
});

// fails if: the rewrite answered, or the draft kept for the Run Worker, loses or gains a field
it("the rewrite answered and the draft kept for the Run Worker keep their fields", () => {
  const kept = { text: "a draft", style: "shorten", model: "gpt-5-mini" };

  expect(RewriteDraftResponse.parse({ text: "Done." })).toEqual({ text: "Done." });
  expect(RewriteDraftResponse.safeParse({ text: "Done.", extra: 1 }).success).toBe(false);
  expect(StoredDraftRewrite.parse(kept)).toEqual(kept);
  expect(StoredDraftRewrite.safeParse({ ...kept, style: "poem" }).success).toBe(false);
  expect(StoredDraftRewrite.safeParse({ text: "a", style: "fix" }).success).toBe(false);
  expect(StoredDraftRewrite.safeParse({ ...kept, room: "x" }).success).toBe(false);
});

// fails if: the workflow's name differs between the API and the Run Worker, or the refusals' codes are not in the list
it("the workflow is named as the Run Worker exports it, and the refusals have their codes", () => {
  expect(DRAFT_REWRITE_WORKFLOW).toBe("draftRewriteWorkflow");
  expect(ProblemCode.parse("draft_rewrite_unavailable")).toBe("draft_rewrite_unavailable");
  expect(ProblemCode.parse("rate_limited")).toBe("rate_limited");
});
