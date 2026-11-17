import { registerBunOAuthFlows } from "@earendil-works/pi-ai/bun-oauth";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";

/**
 * pi's subscription providers, the one way the Runs and the start check get them.
 *
 * #1072: pi loads each OAuth flow through an import relative to its own file (`auth/oauth/load.js`), which a bundle
 * moves into dist/main.mjs, where `./openai-codex.js` does not exist: from the image every subscription Run failed
 * with oauth_auth, from source it worked. pi's own escape is to register the flows statically; despite the name,
 * `registerBunOAuthFlows` only hands pi the flows imported with it, and works the same on Node and from source.
 */
export function subscriptionProviders() {
  registerBunOAuthFlows();
  return { codex: openaiCodexProvider(), anthropic: anthropicProvider() };
}
