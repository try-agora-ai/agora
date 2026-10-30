import fs from "node:fs/promises";
import { join } from "node:path";
import { type Credential, InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { AgentRuntimeError } from "../../ports/agent-runtime.ts";

export type SubscriptionCredentialsOptions = {
  codex?: string | undefined;
  anthropic?: string | undefined;
  workspaceIds: string[];
  directory: string;
  onRefresh?: ((provider: string, result: "ok" | "error") => void) | undefined;
};

/** ADR-0076: one replica, atomic private files on a durable volume; environment seeds never replace saved tokens. */
export class SubscriptionCredentials extends InMemoryCredentialStore {
  private readonly options: SubscriptionCredentialsOptions;
  private readonly onRefresh: NonNullable<SubscriptionCredentialsOptions["onRefresh"]>;
  constructor(options: SubscriptionCredentialsOptions) {
    super();
    this.options = options;
    this.onRefresh = options.onRefresh ?? (() => undefined);
  }

  override async read(provider: string): Promise<Credential | undefined> {
    const memory = await super.read(provider);
    if (memory) return memory;
    if (provider !== "anthropic" && provider !== "openai-codex") return undefined;
    const seed = provider === "anthropic" ? this.options.anthropic : this.options.codex;
    if (!seed) return undefined;
    try {
      let text: string;
      try {
        text = String(await fs.readFile(join(this.options.directory, `${provider}.json`)));
      } catch (error) {
        if (Reflect.get(Object(error), "code") !== "ENOENT") throw error;
        text = seed;
      }
      const value = JSON.parse(text);
      if (
        value.type !== "oauth" ||
        typeof value.access !== "string" ||
        !value.access ||
        typeof value.refresh !== "string" ||
        !value.refresh ||
        !Number.isFinite(value.expires)
      )
        throw new Error();
      return value;
    } catch {
      throw new AgentRuntimeError("The subscription credential is unavailable", { retryable: false });
    }
  }

  override modify(provider: string, fn: (current: Credential | undefined) => Promise<Credential | undefined>) {
    return super.modify(provider, async () => {
      const current = await this.read(provider);
      let next: Credential | undefined;
      try {
        next = await fn(current);
        if (next !== undefined) {
          await fs.mkdir(this.options.directory, { recursive: true, mode: 0o700 });
          const path = join(this.options.directory, `${provider}.json`);
          await fs.writeFile(`${path}.tmp`, JSON.stringify(next), { mode: 0o600, flush: true });
          await fs.rename(`${path}.tmp`, path);
          this.onRefresh(provider, "ok");
        }
        return next;
      } catch {
        this.onRefresh(provider, "error");
        // ADR-0076: a successful rotation cannot be discarded even when the durable volume fails.
        if (next) return next;
        throw new AgentRuntimeError("The subscription credential could not be renewed", { retryable: false });
      }
    });
  }
}
