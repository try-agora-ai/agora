import { expect, it } from "vitest";
import { Checklist } from "./checklist.ts";
import { Secrets } from "./secrets.ts";

// #260: what a check's problem may tell, since the report goes to an issue: no secret the command knows, whatever its
// length or its letters, and no credential in the shapes a call carries one.

// The secrets the command knows. Each case says what of them, or of a credential it does not know, must not be told;
// a canary word marks each, and no secret holds another's canary, so a case passes only by its own rule.
const SECRETS = [
  "ntn_syntheticcanarysecret\nsecondlinekestrel",
  "kiwi",
  "GOCSPX-heron-client-secret",
  "1//falcon.0123456789abcdefghij",
];

async function problemOf(look: () => Promise<true | string>): Promise<string> {
  const checklist = new Checklist(new Secrets(SECRETS));
  await checklist.check("load", "a check", look);
  return checklist.checks[0]?.problem ?? "";
}

const thrown = (message: string) => () => Promise.reject(new TypeError(message));

// fails if: a secret the command knows, or a credential a message carries, reaches the problem the report tells
it.each([
  [
    "a token with a line break, whole",
    thrown('Headers.append: "ntn_syntheticcanarysecret\nsecondlinekestrel" is an invalid header value.'),
    ["canary", "kestrel"],
  ],
  ["the second line of a token, alone", thrown("unexpected secondlinekestrel in the answer"), ["kestrel"]],
  ["the first line of a token, alone", thrown("unexpected ntn_syntheticcanarysecret in the answer"), ["canary"]],
  ["a secret with a run of digits like an id", thrown("refused 1//falcon.0123456789abcdefghij"), ["falcon", "ghij"]],
  ["a short secret without digits", thrown("the service refused kiwi"), ["kiwi"]],
  ["a secret returned as the problem", () => Promise.resolve("Google refused GOCSPX-heron-client-secret"), ["heron"]],
  ["a bearer token the command does not know", thrown("sent Bearer ya29.unknownwren and failed"), ["wren"]],
  ["an Authorization header", thrown("failed: Authorization: Basic swallow\nretrying"), ["swallow"]],
  ["an access_token parameter", thrown("POST /token?access_token=ya29.robin&x=1 failed"), ["robin"]],
  ["a refresh_token parameter", thrown("body refresh_token=1%2F%2Fmagpie&grant_type=refresh_token"), ["magpie"]],
  ["a client_secret parameter", thrown("body client_secret=othersparrow&client_id=x"), ["sparrow"]],
  ["an access_token in JSON", thrown('answer {"access_token": "ya29.osprey", "expires_in": 3599}'), ["osprey"]],
])("%s is told without the secret", async (_case, look, leaked) => {
  const problem = await problemOf(look);

  for (const word of leaked) expect(problem).not.toContain(word);
});

// fails if: the redaction takes away the words that say what went wrong, so the founder cannot tell the failure
it("keeps the rest of the message", async () => {
  expect(await problemOf(thrown("sent Bearer ya29.unknownwren and failed"))).toBe("sent Bearer :secret and failed");
  expect(await problemOf(thrown("the service refused kiwi"))).toBe("the service refused :secret");
});
