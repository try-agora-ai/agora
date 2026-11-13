import { expect, it } from "vitest";
import { inviteAddressOf, readInviteAddress } from "./invite-address.ts";

const atlas = { id: "01a1d2f5-9639-7d71-b6dc-a1c0cccedeec", name: "Átlas Bot" };

// fails if: an agent's address does not read back to it, or an address of another domain is taken
it("an agent's address reads back to its slug and digits, only at our domain", () => {
  const address = inviteAddressOf(atlas, "agents.tryagora.ai");
  expect(address).toBe("atlas-bot-a1c0cccedeec@agents.tryagora.ai");
  expect(readInviteAddress(address.toUpperCase(), "agents.tryagora.ai")).toEqual({
    slug: "atlas-bot",
    suffix: "a1c0cccedeec",
  });
  expect(readInviteAddress(address, "evil.test")).toBeNull();
  expect(readInviteAddress("ana@acme.test", "agents.tryagora.ai")).toBeNull();
});
