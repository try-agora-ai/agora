import { expect, it } from "vitest";
import { GovernanceBody, GovernanceResponse } from "./governance.ts";

// fails if: Governance accepts a choice other than Everyone and Owners only, or a field it does not know (#948)
it.each([
  { body: { agentCreation: "everyone" }, ok: true },
  { body: { agentCreation: "owners" }, ok: true },
  { body: { agentCreation: "admins" }, ok: false },
  { body: {}, ok: false },
  { body: { agentCreation: "owners", groups: [] }, ok: false },
])("Governance body $body: $ok", ({ body, ok }) => {
  expect(GovernanceBody.safeParse(body).success).toBe(ok);
  expect(GovernanceResponse.safeParse(body).success).toBe(ok);
});
