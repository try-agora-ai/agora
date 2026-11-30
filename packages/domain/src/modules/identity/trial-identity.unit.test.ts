import { expect, it } from "vitest";
import { trialIdentityOf } from "./trial-identity.ts";

// fails if: two spellings of one mailbox take two Trials, or two mailboxes share one (#1413, ADR-0173)
it.each([
  { email: "Ada@Acme.test", expected: "ada@acme.test" },
  { email: "  ada@acme.test ", expected: "ada@acme.test" },
  { email: "ada+trial2@acme.test", expected: "ada@acme.test" },
  { email: "a.da@acme.test", expected: "a.da@acme.test" },
  { email: "A.Da+x@Gmail.com", expected: "ada@gmail.com" },
  { email: "a.d.a@googlemail.com", expected: "ada@gmail.com" },
  { email: "+only@acme.test", expected: "+only@acme.test" },
])("$email takes the Trial of $expected", ({ email, expected }) => {
  expect(trialIdentityOf(email)).toBe(expected);
});
