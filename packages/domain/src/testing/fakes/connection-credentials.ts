import { uuidv7 } from "../../platform/ids.ts";
import { err, ok } from "../../platform/result.ts";
import type { ConnectedAccount, ConnectionCredentials, OAuthProvider } from "../../ports/connection-credentials.ts";

type ConnectInput = Parameters<ConnectionCredentials["connect"]>[0];

/** What the provider sends back to the redirect address: a code on approval, an error on refusal. */
export type ProviderReturn = { state: string; code: string } | { state: string; error: string };

/**
 * The vault and the providers behind it, faked in memory. The authorization address carries the state as a real one
 * does; the test plays the person at the provider with `approve` or `deny`, and the codes it hands out are taken once,
 * as a provider takes them. The credentials kept, and not retired, are in `credentials`, never with a token.
 */
export class FakeConnectionCredentials implements ConnectionCredentials {
  readonly credentials: Array<{
    id: string;
    workspaceId: string;
    connectionId: string;
    provider: OAuthProvider;
    account: ConnectedAccount;
    status: "active" | "invalid";
    /** Moves at each change of the tokens or the status, as the vault's `updated_at`. */
    version: number;
  }> = [];
  private versions = 0;
  private readonly codes = new Map<string, { provider: OAuthProvider; account: ConnectedAccount }>();
  private unavailable = false;
  private held: { arrived: () => void; released: Promise<void> } | undefined;

  async authorizationUrl(input: { provider: OAuthProvider; state: string; redirectUri: string }): Promise<string> {
    const query = new URLSearchParams({ state: input.state, redirect_uri: input.redirectUri });
    return `https://oauth.test/${input.provider}/authorize?${query}`;
  }

  /** The person authorizes at the provider, as `account`: what comes back to the redirect address. */
  approve(authorizationUrl: string, account: ConnectedAccount): ProviderReturn {
    const url = new URL(authorizationUrl);
    const provider = url.pathname.split("/")[1];
    if (provider !== "notion" && provider !== "google_drive") throw new Error(`Not an address of ours: ${url}`);
    const code = `code-${uuidv7(new Date())}`;
    this.codes.set(code, { provider, account });
    return { state: url.searchParams.get("state") ?? "", code };
  }

  /** The person refuses at the provider. */
  deny(authorizationUrl: string): ProviderReturn {
    return { state: new URL(authorizationUrl).searchParams.get("state") ?? "", error: "access_denied" };
  }

  /** The next exchange finds the provider down. */
  failNextExchange(): void {
    this.unavailable = true;
  }

  /**
   * The next exchange stops at the provider: `arrived` settles when it gets there, and it answers after `release`. The
   * test changes something meanwhile, as a person would while the provider takes its time.
   */
  holdNextExchange(): { arrived: Promise<void>; release: () => void } {
    const arrived = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    this.held = { arrived: arrived.resolve, released: released.promise };
    return { arrived: arrived.promise, release: released.resolve };
  }

  /** The provider takes the code once, after the hold and the outage a test asked for. */
  private async exchange(input: { provider: OAuthProvider; code: string }) {
    const held = this.held;
    this.held = undefined;
    if (held) {
      held.arrived();
      await held.released;
    }
    if (this.unavailable) {
      this.unavailable = false;
      return err({ code: "provider_unavailable" as const });
    }
    const granted = this.codes.get(input.code);
    this.codes.delete(input.code);
    if (!granted || granted.provider !== input.provider) return err({ code: "code_refused" as const });
    return ok(granted.account);
  }

  async connect(input: ConnectInput) {
    const granted = await this.exchange(input);
    if (!granted.ok) return granted;
    const id = uuidv7(new Date());
    this.credentials.push({
      id,
      workspaceId: input.workspaceId,
      connectionId: input.connectionId,
      provider: input.provider,
      account: granted.value,
      status: "active",
      version: ++this.versions,
    });
    return ok({ credentialId: id, account: granted.value });
  }

  async reconnect(input: Parameters<ConnectionCredentials["reconnect"]>[0]) {
    const credential = this.credentials.find(
      (each) => each.id === input.credentialId && each.workspaceId === input.workspaceId,
    );
    if (!credential) return err({ code: "credential_not_found" as const });
    const granted = await this.exchange(input);
    if (!granted.ok) return granted;
    if (input.sameAccount && granted.value.id !== credential.account.id) {
      return err({ code: "account_mismatch" as const });
    }
    credential.account = granted.value;
    credential.status = "active";
    credential.version = ++this.versions;
    return ok({ account: granted.value, version: credential.version });
  }

  async invalidate(input: Parameters<ConnectionCredentials["invalidate"]>[0]) {
    const credential = this.credentials.find(
      (each) => each.id === input.credentialId && each.workspaceId === input.workspaceId,
    );
    if (!credential || credential.version !== input.version) return ok(false);
    credential.status = "invalid";
    credential.version = ++this.versions;
    return ok(true);
  }

  async retire(input: { workspaceId: string; credentialId: string }) {
    const index = this.credentials.findIndex(
      (each) => each.id === input.credentialId && each.workspaceId === input.workspaceId,
    );
    if (index >= 0) this.credentials.splice(index, 1);
    return ok(undefined);
  }
}
