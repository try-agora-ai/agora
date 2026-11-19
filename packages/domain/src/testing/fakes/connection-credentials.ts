import { uuidv7 } from "../../platform/ids.ts";
import { err, ok } from "../../platform/result.ts";
import type {
  CatalogClient,
  ConnectedAccount,
  ConnectionCredentials,
  OAuthProvider,
} from "../../ports/connection-credentials.ts";
import type { ToolTokens } from "../../ports/tool-tokens.ts";

type ConnectInput = Parameters<ConnectionCredentials["connect"]>[0];
type ReplaceAnswer = Awaited<ReturnType<ConnectionCredentials["replaceToken"]>>;

/** What the provider sends back to the redirect address: a code on approval, an error on refusal. */
export type ProviderReturn = { state: string; code: string } | { state: string; error: string };

/**
 * The vault and the providers behind it, faked in memory. The authorization address carries the state as a real one
 * does; the test plays the person at the provider with `approve` or `deny`, and the codes it hands out are taken once,
 * as a provider takes them. The credentials kept, and not retired, are in `credentials`, never with a token.
 */
export class FakeConnectionCredentials implements ConnectionCredentials, ToolTokens {
  readonly credentials: Array<{
    id: string;
    workspaceId: string;
    connectionId: string;
    provider: OAuthProvider | "mcp" | "openai_codex";
    account: ConnectedAccount;
    status: "active" | "invalid";
    /** The authorization the tokens came from: 1 at the connection, the next one at each reconnection, as the vault's. */
    grant: number;
    /** #624: the person whose own account it is; `null` for the workspace's. */
    userId: string | null;
  }> = [];
  /** #382: the token of each Tool's credential, by credential, apart from `credentials`, which never shows one. */
  private readonly tokens = new Map<string, string>();
  private readonly codes = new Map<string, { provider: OAuthProvider; account: ConnectedAccount }>();
  /** #642: each authorization at a Tool's MCP server the vault was asked for, with the catalog's client it was sent. */
  readonly mcpAuthorizations: Array<{
    workspaceId: string;
    connectionId: string;
    serverUrl: string;
    state: string;
    client: CatalogClient | null;
    /** #624: the person of an authorization of their own account, which reuses the workspace's client. */
    userId: string | null;
  }> = [];
  private readonly mcpCodes = new Map<string, { state: string; token: string }>();
  private unavailable = false;
  private held: { arrived: () => void; released: Promise<void> } | undefined;
  private heldAnswer: { arrived: () => void; released: Promise<void> } | undefined;
  private heldWrite:
    | {
        arrived: () => void;
        gaveUp: Promise<void>;
        released: Promise<void>;
        written: (answer: Promise<ReplaceAnswer>) => void;
      }
    | undefined;

  async authorizationUrl(input: { provider: OAuthProvider; state: string; redirectUri: string }) {
    const query = new URLSearchParams({ state: input.state, redirect_uri: input.redirectUri });
    return ok(`https://oauth.test/${input.provider}/authorize?${query}`);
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

  /**
   * The next reconnection, or replacement of a Tool's token, replaces the credential and stops before its answer
   * reaches the API: `arrived` settles then, and the answer goes after `release`. The test runs another one meanwhile,
   * as the network may reorder two.
   */
  holdNextAnswer(): { arrived: Promise<void>; release: () => void } {
    const arrived = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    this.heldAnswer = { arrived: arrived.resolve, released: released.promise };
    return { arrived: arrived.promise, release: released.resolve };
  }

  /**
   * The next replacement of a Tool's token reaches the vault and waits there before it writes: `arrived` settles then.
   * `giveUp` answers the API `vault_unavailable`, as its deadline passing would, while the write is still on its way;
   * `release` lets the write go on and settles with the vault's answer to it, which no one waits for any more.
   */
  holdNextWrite(): { arrived: Promise<void>; giveUp: () => void; release: () => Promise<ReplaceAnswer> } {
    const arrived = Promise.withResolvers<void>();
    const gaveUp = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    const written = Promise.withResolvers<ReplaceAnswer>();
    this.heldWrite = {
      arrived: arrived.resolve,
      gaveUp: gaveUp.promise,
      released: released.promise,
      written: written.resolve,
    };
    return {
      arrived: arrived.promise,
      giveUp: gaveUp.resolve,
      release: () => {
        released.resolve();
        return written.promise;
      },
    };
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
      grant: 1,
      userId: null,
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
      return err({ code: "account_mismatch" as const, account: granted.value });
    }
    credential.account = granted.value;
    credential.status = "active";
    credential.grant += 1;
    const answer = ok({ account: granted.value, grant: credential.grant });
    const held = this.heldAnswer;
    this.heldAnswer = undefined;
    if (held) {
      held.arrived();
      await held.released;
    }
    return answer;
  }

  async invalidate(input: Parameters<ConnectionCredentials["invalidate"]>[0]) {
    const credential = this.credentials.find(
      (each) => each.id === input.credentialId && each.workspaceId === input.workspaceId,
    );
    if (!credential || credential.grant !== input.grant) return ok(false);
    credential.status = "invalid";
    return ok(true);
  }

  /** #622: the issuer the server's metadata names; a catalog client of another issuer is refused, as the vault does. */
  mcpIssuer: string | null = null;

  async mcpAuthorizationUrl(input: Parameters<ConnectionCredentials["mcpAuthorizationUrl"]>[0]) {
    if (input.client !== null && this.mcpIssuer !== null && input.client.issuer !== this.mcpIssuer) {
      return err({ code: "issuer_refused" as const });
    }
    this.mcpAuthorizations.push({
      workspaceId: input.workspaceId,
      connectionId: input.connectionId,
      serverUrl: input.serverUrl,
      state: input.state,
      client: input.client,
      userId: null,
    });
    const query = new URLSearchParams({ state: input.state, redirect_uri: input.redirectUri });
    return ok(`https://oauth.test/mcp/authorize?${query}`);
  }

  /** #642: the Owner authorizes at the MCP server's authorization server, which will grant `token`. */
  approveMcp(authorizationUrl: string, token: string): { state: string; code: string } {
    const state = new URL(authorizationUrl).searchParams.get("state") ?? "";
    const code = `code-${uuidv7(new Date())}`;
    this.mcpCodes.set(code, { state, token });
    return { state, code };
  }

  async mcpConnect(input: Parameters<ConnectionCredentials["mcpConnect"]>[0]) {
    const granted = this.mcpCodes.get(input.code);
    this.mcpCodes.delete(input.code);
    const userId = input.userId ?? null;
    const pending = this.mcpAuthorizations.find(
      (each) =>
        each.state === input.state &&
        each.connectionId === input.connectionId &&
        each.workspaceId === input.workspaceId &&
        each.userId === userId,
    );
    if (!granted || !pending || granted.state !== input.state) return err({ code: "code_refused" as const });
    // As the vault's `credential_connection_in_use`: one credential in use per Connection and person.
    if (this.credentials.some((each) => each.connectionId === input.connectionId && each.userId === userId)) {
      throw new Error("The vault answered 409 credential_exists");
    }
    const id = uuidv7(new Date());
    const account = { id: pending.serverUrl, name: null, email: null };
    this.credentials.push({
      id,
      workspaceId: input.workspaceId,
      connectionId: input.connectionId,
      provider: "mcp",
      account,
      status: "active",
      grant: 1,
      userId,
    });
    this.tokens.set(id, granted.token);
    return ok({ credentialId: id });
  }

  /** #624: a person's own authorization, with the client of the workspace's connection, as the vault's. */
  async mcpPersonalAuthorizationUrl(input: Parameters<ConnectionCredentials["mcpPersonalAuthorizationUrl"]>[0]) {
    const shared = this.credentials.find(
      (each) =>
        each.workspaceId === input.workspaceId &&
        each.connectionId === input.connectionId &&
        each.provider === "mcp" &&
        each.userId === null,
    );
    const started = this.mcpAuthorizations.find(
      (each) => each.connectionId === input.connectionId && each.userId === null,
    );
    if (!shared || !started) return err({ code: "not_connected" as const });
    this.mcpAuthorizations.push({
      workspaceId: input.workspaceId,
      connectionId: input.connectionId,
      serverUrl: started.serverUrl,
      state: input.state,
      client: started.client,
      userId: input.userId,
    });
    const query = new URLSearchParams({ state: input.state, redirect_uri: input.redirectUri });
    return ok(`https://oauth.test/mcp/authorize?${query}`);
  }

  /** #642: the vault renewed the credential's access token: a new token of the same grant, as the vault's renewal. */
  renewToolToken(credentialId: string, token: string): void {
    if (!this.tokens.has(credentialId)) throw new Error("No such Tool credential");
    this.tokens.set(credentialId, token);
  }

  /** #382: the token the Tool's credential holds now, as the Run Worker would read it; undefined when there is none. */
  tokenOf(credentialId: string): string | undefined {
    return this.tokens.get(credentialId);
  }

  async storeToken(input: Parameters<ConnectionCredentials["storeToken"]>[0]) {
    const id = uuidv7(new Date());
    const account = { id: input.accountName, name: input.accountName, email: null };
    this.credentials.push({
      id,
      workspaceId: input.workspaceId,
      connectionId: input.connectionId,
      provider: "mcp",
      account,
      status: "active",
      grant: 1,
      userId: null,
    });
    this.tokens.set(id, input.token);
    return ok({ credentialId: id });
  }

  async replaceToken(input: Parameters<ConnectionCredentials["replaceToken"]>[0]): Promise<ReplaceAnswer> {
    const heldWrite = this.heldWrite;
    this.heldWrite = undefined;
    if (heldWrite) {
      heldWrite.arrived();
      heldWrite.written(heldWrite.released.then(() => this.writeToken(input)));
      await heldWrite.gaveUp;
      return err({ code: "vault_unavailable" as const });
    }
    return this.writeToken(input);
  }

  private async writeToken(input: Parameters<ConnectionCredentials["replaceToken"]>[0]): Promise<ReplaceAnswer> {
    const credential = this.credentials.find(
      (each) => each.id === input.credentialId && each.workspaceId === input.workspaceId,
    );
    if (!credential) return err({ code: "credential_not_found" as const });
    if (credential.grant !== input.grant) {
      return err({ code: "credential_superseded" as const, grant: credential.grant });
    }
    credential.account = { id: input.accountName, name: input.accountName, email: null };
    credential.status = "active";
    credential.grant += 1;
    this.tokens.set(credential.id, input.token);
    const held = this.heldAnswer;
    this.heldAnswer = undefined;
    if (held) {
      held.arrived();
      await held.released;
    }
    return ok({ grant: credential.grant });
  }

  /** #1166: each device code the vault started, and where the person is with it at the provider. */
  readonly deviceAuthorizations: Array<{
    id: string;
    workspaceId: string;
    connectionId: string;
    userCode: string;
    status: "pending" | "connected" | "denied" | "expired";
    approvedAs: ConnectedAccount | null;
    credentialId: string | null;
  }> = [];
  private deviceUnavailable = false;

  private heldDevicePoll: { arrived: () => void; released: Promise<void> } | undefined;

  /** #1166: the next poll of a device code says it arrived, and answers only once the test releases it. */
  holdNextDevicePoll(): { arrived: Promise<void>; release: () => void } {
    const arrival = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    this.heldDevicePoll = { arrived: () => arrival.resolve(), released: release.promise };
    return { arrived: arrival.promise, release: () => release.resolve() };
  }

  /** #1166: the next poll of a device code does its work at the vault and loses its answer, as a timeout would. */
  loseNextDevicePollAnswer(): void {
    this.devicePollAnswerLost = true;
  }
  private devicePollAnswerLost = false;

  /** #1166: the next retirement finds the vault down. */
  failNextRetire(): void {
    this.retireUnavailable = true;
  }
  private retireUnavailable = false;

  /** #1166: the next reading of a credential's status finds the vault down. */
  failNextStatus(): void {
    this.statusUnavailable = true;
  }
  private statusUnavailable = false;

  /** #1166: the next start or poll of a device code finds the provider down. */
  failNextDeviceCall(): void {
    this.deviceUnavailable = true;
  }

  /** #1166: the person enters `userCode` at the provider and approves as `account`. */
  approveDevice(userCode: string, account: ConnectedAccount): void {
    this.deviceByCode(userCode).approvedAs = account;
  }

  denyDevice(userCode: string): void {
    this.deviceByCode(userCode).status = "denied";
  }

  expireDevice(userCode: string): void {
    this.deviceByCode(userCode).status = "expired";
  }

  /** #1166: the provider stopped taking the subscription's tokens, as a refused renewal leaves it. */
  invalidateCredential(credentialId: string): void {
    const credential = this.credentials.find((each) => each.id === credentialId);
    if (!credential) throw new Error("FakeConnectionCredentials: no such credential");
    credential.status = "invalid";
  }

  private deviceByCode(userCode: string) {
    const device = this.deviceAuthorizations.find((each) => each.userCode === userCode);
    if (!device) throw new Error(`FakeConnectionCredentials: no device code ${userCode}`);
    return device;
  }

  async startDeviceAuthorization(input: { workspaceId: string; connectionId: string }) {
    if (this.deviceUnavailable) {
      this.deviceUnavailable = false;
      return err({ code: "provider_unavailable" as const });
    }
    const id = uuidv7(new Date());
    const userCode = `CODE-${this.deviceAuthorizations.length + 1}`;
    this.deviceAuthorizations.push({
      id,
      workspaceId: input.workspaceId,
      connectionId: input.connectionId,
      userCode,
      status: "pending",
      approvedAs: null,
      credentialId: null,
    });
    return ok({
      authorizationId: id,
      verificationUri: "https://auth.openai.test/codex/device",
      userCode,
      intervalSeconds: 5,
      expiresAt: new Date("2026-01-01T00:15:00.000Z"),
    });
  }

  async pollDeviceAuthorization(input: { workspaceId: string; authorizationId: string }) {
    const device = this.deviceAuthorizations.find(
      (each) => each.id === input.authorizationId && each.workspaceId === input.workspaceId,
    );
    if (!device) return err({ code: "authorization_not_found" as const });
    if (this.deviceUnavailable) {
      this.deviceUnavailable = false;
      return err({ code: "provider_unavailable" as const });
    }
    const held = this.heldDevicePoll;
    this.heldDevicePoll = undefined;
    if (held) {
      held.arrived();
      await held.released;
    }
    if (device.status === "pending" && device.approvedAs) {
      const credentialId = uuidv7(new Date());
      this.credentials.push({
        id: credentialId,
        workspaceId: device.workspaceId,
        connectionId: device.connectionId,
        provider: "openai_codex",
        account: device.approvedAs,
        status: "active",
        grant: 1,
        userId: null,
      });
      device.status = "connected";
      device.credentialId = credentialId;
    }
    if (this.devicePollAnswerLost) {
      this.devicePollAnswerLost = false;
      return err({ code: "provider_unavailable" as const });
    }
    if (device.status === "connected" && device.credentialId && device.approvedAs) {
      return ok({ status: "connected" as const, credentialId: device.credentialId, account: device.approvedAs });
    }
    return ok({ status: device.status === "connected" ? ("pending" as const) : device.status });
  }

  async credentialStatus(input: { workspaceId: string; credentialId: string }) {
    const credential = this.credentials.find(
      (each) => each.id === input.credentialId && each.workspaceId === input.workspaceId,
    );
    if (this.statusUnavailable) {
      this.statusUnavailable = false;
      return err({ code: "vault_unavailable" as const });
    }
    if (!credential) return err({ code: "credential_not_found" as const });
    return ok(credential.status);
  }

  async retire(input: { workspaceId: string; credentialId: string; userId?: string }) {
    if (this.retireUnavailable) {
      this.retireUnavailable = false;
      return err({ code: "vault_unavailable" as const });
    }
    const target = this.credentials.find(
      (each) =>
        each.id === input.credentialId &&
        each.workspaceId === input.workspaceId &&
        each.userId === (input.userId ?? null),
    );
    if (!target) return ok(undefined);
    // As the vault's: the workspace's retirement takes the personal accounts of its Connection with it (#624).
    const retired = this.credentials.filter(
      (each) => each === target || (target.userId === null && each.connectionId === target.connectionId),
    );
    for (const each of retired) {
      this.credentials.splice(this.credentials.indexOf(each), 1);
      this.tokens.delete(each.id);
    }
    return ok(undefined);
  }

  /** #384: the token of a Tool's credential, as the Run Worker reads it; only of the workspace's own credential. */
  async readToolToken(input: { workspaceId: string; credentialId: string; userId?: string }) {
    // #625: as the vault's, a personal credential is found only as its person's, and the workspace's as no one's.
    const credential = this.credentials.find(
      (each) =>
        each.id === input.credentialId &&
        each.workspaceId === input.workspaceId &&
        each.provider === "mcp" &&
        each.userId === (input.userId ?? null),
    );
    const token = this.tokens.get(input.credentialId);
    if (!credential || token === undefined) return err({ code: "credential_not_found" as const });
    if (credential.status === "invalid") return err({ code: "credential_invalid" as const });
    return ok({ token, grant: credential.grant });
  }
}
