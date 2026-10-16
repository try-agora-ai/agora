import { expect, it } from "vitest";
import { invitePerson } from "../../modules/identity/invite-person.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { createLogMailer } from "./log-mailer.ts";

// fails if: the mailer that sends nothing reports the email as sent, or logs both that it did and did not send
it("with no provider the invite reports the email as not sent, in one line that says so", async () => {
  const testDeps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(testDeps, { subject: "google-ada", email: "ada@acme.test", name: "Ada" });
  const deps = { ...testDeps, mailer: createLogMailer(testDeps.logger) };

  const result = await invitePerson(deps, owner.auth, { email: "grace@acme.test" });

  expect(result.ok && result.value.emailSent).toBe(false);
  const emailLines = testDeps.logger.lines.filter((line) => String(line.msg).includes("email"));
  expect(emailLines.map(({ level, msg, kind }) => ({ level, msg, kind }))).toEqual([
    { level: "warn", msg: "email not sent: no provider configured", kind: "invite" },
  ]);
});
