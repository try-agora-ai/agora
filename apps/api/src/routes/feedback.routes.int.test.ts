import { FeedbackAvailableResponse, MeResponse, Problem, WorkspaceResponse } from "@agora/contracts";
import { makeTestDeps, signIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// #1232: "Send feedback" in the profile menu, emailed to the Agora team's address.

const TEAM = "team@agora.test";
const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const BROWSER = "Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0";

type App = ReturnType<typeof createApp>;

const feedback = {
  kind: "problem",
  text: "The tangerine-7731 Room did not load.",
  screen: "/rooms/room_1",
  appVersion: "abc123",
};

const post = (app: App, session: Headers, body: unknown) =>
  app.request("/feedback", {
    method: "POST",
    headers: { ...Object.fromEntries(session), "content-type": "application/json", "user-agent": BROWSER },
    body: JSON.stringify(body),
  });

async function adaInAcme(app: App, deps: ReturnType<typeof makeTestDeps>) {
  const session = await signIn(deps, "google", ada);
  const workspace = await expectJson(
    await app.request("/workspaces", {
      method: "POST",
      headers: { ...Object.fromEntries(session), "content-type": "application/json" },
      body: JSON.stringify({ name: "Acme Room plans" }),
    }),
    201,
    WorkspaceResponse,
  );
  const me = await expectJson(await app.request("/me", { headers: session }), 200, MeResponse);
  return { session, userId: me.user.id, workspaceId: workspace.id };
}

// fails if: the email does not reach the team's address, or misses the text, the kind, the prefixed ids, the screen,
// the browser or the version; or it carries the person's address or the workspace's name; or the text reaches a log
it("a feedback is emailed to the team with its text, kind, ids, screen, browser and version, and nothing is logged", async () => {
  const deps = makeTestDeps();
  const app = createApp({ ...deps, feedbackEmailTo: TEAM });
  const { session, userId, workspaceId } = await adaInAcme(app, deps);
  expect(
    await expectJson(await app.request("/feedback", { headers: session }), 200, FeedbackAvailableResponse),
  ).toEqual({ available: true });
  const before = deps.logger.lines.length;

  const res = await post(app, session, feedback);

  expect(res.status).toBe(204);
  expect(deps.mailer.sent).toHaveLength(1);
  const [email] = deps.mailer.sent;
  expect(email).toMatchObject({ kind: "feedback", to: TEAM, subject: `[Agora feedback] Problem from ${userId}` });
  expect(email?.text).toBe(
    [
      "Kind: Problem",
      `Person: ${userId}`,
      `Workspace: ${workspaceId}`,
      "Screen: /rooms/room_1",
      `Browser: ${BROWSER}`,
      "Version: abc123",
      "",
      feedback.text,
    ].join("\n"),
  );
  expect(userId).toMatch(/^user_/);
  expect(workspaceId).toMatch(/^workspace_/);
  for (const leak of [ada.email, "Acme Room plans"]) expect(JSON.stringify(email)).not.toContain(leak);
  const lines = JSON.stringify(deps.logger.lines.slice(before));
  expect(lines).toContain("email sent");
  expect(lines).not.toContain("tangerine-7731");
});

// fails if: a person goes past the hourly limit unrefused, or the refusal does not say when to send again
it("past five feedbacks in an hour, the next is refused with a clear message and no email leaves", async () => {
  const deps = makeTestDeps();
  const app = createApp({ ...deps, feedbackEmailTo: TEAM });
  const { session } = await adaInAcme(app, deps);
  for (let sent = 0; sent < 5; sent += 1) expect((await post(app, session, feedback)).status).toBe(204);

  const res = await post(app, session, feedback);

  const body = await expectJson(res, 429, Problem);
  expect(body.code).toBe("rate_limited");
  expect(body.detail).toBe("You sent a lot of feedback in the last hour. Wait a little before sending more.");
  expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
  expect(deps.mailer.sent).toHaveLength(5);
});

// fails if: without the team's address the routes exist for a person signed in, or an email leaves
it("without the team's address, both routes answer 404 and nothing is sent", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session } = await adaInAcme(app, deps);

  expect((await expectJson(await app.request("/feedback", { headers: session }), 404, Problem)).code).toBe("not_found");
  expect((await expectJson(await post(app, session, feedback), 404, Problem)).code).toBe("not_found");
  expect(deps.mailer.sent).toEqual([]);
});

// fails if: a request without a session is taken
it("without a session, sending is refused", async () => {
  const deps = makeTestDeps();
  const app = createApp({ ...deps, feedbackEmailTo: TEAM });

  const res = await app.request("/feedback", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(feedback),
  });

  expect((await expectJson(res, 401, Problem)).code).toBe("unauthorized");
  expect(deps.mailer.sent).toEqual([]);
});

// fails if: an empty text or one past the limit reaches the mailer
it("an empty text and one past the limit are refused by the contract", async () => {
  const deps = makeTestDeps();
  const app = createApp({ ...deps, feedbackEmailTo: TEAM });
  const { session } = await adaInAcme(app, deps);

  expect((await post(app, session, { ...feedback, text: "  " })).status).toBe(400);
  expect((await post(app, session, { ...feedback, text: "a".repeat(4001) })).status).toBe(400);
  expect(deps.mailer.sent).toEqual([]);
});

// fails if: a provider's refusal answers as sent, or its log line carries the text
it("when the provider refuses the email, the person is told it was not sent and the text stays out of the log", async () => {
  const deps = makeTestDeps();
  const app = createApp({ ...deps, feedbackEmailTo: TEAM });
  const { session } = await adaInAcme(app, deps);
  deps.mailer.failNext(Object.assign(new Error("rejected"), { code: "validation_error" }));
  const before = deps.logger.lines.length;

  const res = await post(app, session, feedback);

  expect((await expectJson(res, 503, Problem)).code).toBe("feedback_not_sent");
  const lines = JSON.stringify(deps.logger.lines.slice(before));
  expect(lines).toContain("email send failed");
  expect(lines).not.toContain("tangerine-7731");
});
