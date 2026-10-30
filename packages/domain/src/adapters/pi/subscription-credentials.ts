import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type Credential, InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { AgentRuntimeError } from "../../ports/agent-runtime.ts";
import type { SubscriptionOptions } from "./subscription-models.ts";

export type SubscriptionCredentialsOptions = SubscriptionOptions & {
  directory: string;
  onRefresh?: ((provider: string, result: "ok" | "error") => void) | undefined;
};

/** ADR-0076: one replica, atomic private files on a durable volume; environment seeds never replace saved tokens. */
export class SubscriptionCredentials extends InMemoryCredentialStore {
  private readonly options: SubscriptionCredentialsOptions;
  constructor(options: SubscriptionCredentialsOptions) {
    super();
    this.options = options;
  }

  override async read(provider: string): Promise<Credential | undefined> {
    if (provider !== "anthropic" && provider !== "openai-codex") return undefined;
    const seed = provider === "anthropic" ? this.options.anthropic : this.options.codex;
    if (!seed) return undefined;
    try {
      let text: string;
      try {
        text = await readFile(join(this.options.directory, `${provider}.json`), "utf8");
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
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
      try {
        const next = await fn(current);
        if (next !== undefined) {
          await mkdir(this.options.directory, { recursive: true, mode: 0o700 });
          const path = join(this.options.directory, `${provider}.json`);
          await writeFile(`${path}.tmp`, JSON.stringify(next), { mode: 0o600 });
          await rename(`${path}.tmp`, path);
          this.options.onRefresh?.(provider, "ok");
        }
        return next;
      } catch {
        this.options.onRefresh?.(provider, "error");
        throw new AgentRuntimeError("The subscription credential could not be renewed", { retryable: false });
      }
    });
  }
}
