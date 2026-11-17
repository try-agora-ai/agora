import { SubscriptionCredentials, type SubscriptionCredentialsOptions } from "./subscription-credentials.ts";
import { subscriptionProviders } from "./subscription-providers.ts";

export type SubscriptionAuthCheck = { ok: true; providers: string[] } | { ok: false; reason: string };

/**
 * #1072: each configured subscription credential read and turned into auth as a Run does, without calling the
 * provider, so a worker that could only fail its subscription Runs refuses to start instead. The reason names the
 * provider and the stage, never the credential (ADR-0014).
 */
export async function checkSubscriptionAuth(options: SubscriptionCredentialsOptions): Promise<SubscriptionAuthCheck> {
  const { codex, anthropic } = subscriptionProviders();
  const credentials = new SubscriptionCredentials(options);
  const configured = [
    { seed: options.codex, provider: codex },
    { seed: options.anthropic, provider: anthropic },
  ];
  const providers: string[] = [];
  for (const { seed, provider } of configured) {
    if (!seed) continue;
    let stage = "credential";
    try {
      const credential = await credentials.read(provider.id);
      if (credential?.type !== "oauth" || !provider.auth.oauth) throw new Error();
      stage = "oauth_auth";
      await provider.auth.oauth.toAuth(credential);
    } catch {
      return { ok: false, reason: `The subscription credential of ${provider.id} is unusable (${stage})` };
    }
    providers.push(provider.id);
  }
  return { ok: true, providers };
}
