import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { afterEach, expect, it } from "vitest";
import { invitePerson } from "../../modules/identity/invite-person.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { createResendMailer } from "./resend-mailer.ts";

const API_KEY = "re_test_key_never_real";
const FROM = "Ágora <no-reply@tryagora.ai>";

type Received = { method: string; url: string; headers: IncomingMessage["headers"]; body: unknown };

/** Resend faked at the network edge: answers each request with `respond`, and keeps what it received. */
async function fakeResend(respond: (res: ServerResponse) => void) {
  const received: Received[] = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      received.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers, body: JSON.parse(raw) });
      respond(res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("the fake Resend is not listening on a port");
  return { baseUrl: `http://127.0.0.1:${address.port}`, received };
}

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

const json = (status: number, body: unknown) => (res: ServerResponse) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

const email = {
  kind: "invite" as const,
  to: "grace@acme.test",
  subject: "Ada invited you to Acme on Ágora",
  text: "Open this link to join: https://web.test/invite/secret-token",
};

// fails if: the request leaves out the key, the sender, a field Resend needs or the User-Agent it requires
it("posts the email to Resend's /emails with the key, the sender and the plain text, and reports it sent", async () => {
  const resend = await fakeResend(json(200, { id: "49a3999c-0ce1-4ea6-ab68-afcd6dc2e794" }));
  const mailer = createResendMailer({ apiKey: API_KEY, from: FROM, baseUrl: resend.baseUrl });

  expect(await mailer.send(email)).toBe("sent");

  expect(resend.received).toHaveLength(1);
  const [request] = resend.received;
  expect(request?.method).toBe("POST");
  expect(request?.url).toBe("/emails");
  expect(request?.headers.authorization).toBe("Bearer re_test_key_never_real");
  expect(request?.headers["content-type"]).toBe("application/json");
  expect(request?.headers["user-agent"]).toBe("agora-api");
  expect(request?.body).toEqual({
    from: "Ágora <no-reply@tryagora.ai>",
    to: ["grace@acme.test"],
    subject: "Ada invited you to Acme on Ágora",
    text: "Open this link to join: https://web.test/invite/secret-token",
    tags: [{ name: "kind", value: "invite" }],
  });
});

// fails if: a refusal by Resend counts as sent, or its reason is lost, or its message (which can carry an address)
// becomes the error's
it.each([
  { status: 403, name: "validation_error", code: "HTTP_403" },
  { status: 422, name: "invalid_parameter", code: "HTTP_422" },
  { status: 429, name: "rate_limit_exceeded", code: "HTTP_429" },
  { status: 500, name: "application_error", code: "HTTP_500" },
])("rejects with $code when Resend answers $status", async ({ status, name, code }) => {
  const resend = await fakeResend(json(status, { statusCode: status, name, message: "about grace@acme.test" }));
  const mailer = createResendMailer({ apiKey: API_KEY, from: FROM, baseUrl: resend.baseUrl });

  const failure = await mailer.send(email).then(
    () => undefined,
    (error: unknown) => error,
  );

  expect(failure).toBeInstanceOf(Error);
  expect(failure).toMatchObject({ code });
  expect(failure instanceof Error && failure.message).not.toContain("grace@acme.test");
});

// fails if: a Resend that never answers holds the invite (and the person waiting for it) forever
it("rejects with TIMEOUT when Resend does not answer in time", async () => {
  const resend = await fakeResend(() => undefined); // never answers
  const mailer = createResendMailer({ apiKey: API_KEY, from: FROM, baseUrl: resend.baseUrl, timeoutMs: 100 });

  await expect(mailer.send(email)).rejects.toMatchObject({ code: "TIMEOUT" });
  expect(resend.received).toHaveLength(1);
});

// fails if: reading the answer escapes the timeout's translation, so the failure is logged without its reason
it("rejects with TIMEOUT when Resend sends the headers and never finishes the body", async () => {
  const resend = await fakeResend((res) => {
    res.writeHead(200, { "content-type": "application/json", "content-length": "100" });
    res.write('{"id":');
  });
  const mailer = createResendMailer({ apiKey: API_KEY, from: FROM, baseUrl: resend.baseUrl, timeoutMs: 100 });

  await expect(mailer.send(email)).rejects.toMatchObject({ code: "TIMEOUT" });
});

// fails if: a Resend that cannot be reached is not told apart from one that refused the email
it("rejects with UNREACHABLE when nothing listens at Resend's address", async () => {
  const resend = await fakeResend(json(200, {}));
  await Promise.all(closers.splice(0).map((close) => close()));
  const mailer = createResendMailer({ apiKey: API_KEY, from: FROM, baseUrl: resend.baseUrl });

  await expect(mailer.send(email)).rejects.toMatchObject({ code: "UNREACHABLE" });
});

// fails if: the counters lose their source, or the address, the text, the token or the key reach a log (ADR-0014)
it("an invite through Resend logs the email as sent, and a refusal by reason, with no address, text or key", async () => {
  const testDeps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(testDeps, { subject: "google-ada", email: "ada@acme.test", name: "Ada" });
  // The fake Google and Microsoft refuse every other fetch; past the sign-in, the fake Resend answers instead.
  testDeps.oauth.restore();
  let status = 200;
  const resend = await fakeResend((res) => json(status, status === 200 ? { id: "email-1" } : { name: "x" })(res));
  const deps = { ...testDeps, mailer: createResendMailer({ apiKey: API_KEY, from: FROM, baseUrl: resend.baseUrl }) };

  const sent = await invitePerson(deps, owner.auth, { email: "grace@acme.test" });
  status = 403;
  const refused = await invitePerson(deps, owner.auth, { email: "linus@acme.test" });

  expect(sent.ok && sent.value.emailSent).toBe(true);
  expect(refused.ok && refused.value.emailSent).toBe(false);
  const emailLines = testDeps.logger.lines.filter((line) => /^email /.test(String(line.msg)));
  expect(emailLines.map(({ level, msg, kind, errorCode }) => ({ level, msg, kind, errorCode }))).toEqual([
    { level: "info", msg: "email sent", kind: "invite", errorCode: undefined },
    { level: "error", msg: "email send failed", kind: "invite", errorCode: "HTTP_403" },
  ]);
  const everything = JSON.stringify(testDeps.logger.lines);
  for (const secret of ["grace@acme.test", "linus@acme.test", "token=", API_KEY]) {
    expect(everything).not.toContain(secret);
  }
});
