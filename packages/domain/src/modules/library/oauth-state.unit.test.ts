import { describe, expect, it } from "vitest";
import { hashOAuthState, newOAuthState, oauthRedirectUri } from "./oauth-state.ts";

describe("the state of an OAuth flow", () => {
  // fails if: the state is short or predictable, or what is kept is the state itself
  it("is 32 random bytes in base64url, and only its hash is meant to be kept", () => {
    const first = newOAuthState();
    const second = newOAuthState();

    expect(Buffer.from(first.state, "base64url")).toHaveLength(32);
    expect(first.state).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(first.state).not.toBe(second.state);
    expect(first.stateHash).toBe(hashOAuthState(first.state));
    expect(first.stateHash).not.toContain(first.state);
  });

  // fails if: the hash is not the SHA-256 in hexadecimal that the database column holds
  it("hashes with SHA-256 in hexadecimal", () => {
    expect(hashOAuthState("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  // fails if: the return address is not the API's route behind the web's /api
  it("comes back to the API's return route behind the web's /api", () => {
    expect(oauthRedirectUri("https://app.example")).toBe("https://app.example/api/library/connections/callback");
  });
});
