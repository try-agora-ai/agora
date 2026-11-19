/**
 * #1157: what a run says when Agora could not authenticate with its model's provider (a credential it could not read,
 * store, renew or derive, or a provider not configured), in Manage → Runs and under the Room's "couldn't respond":
 * Agora's failure, not the model refusing. Always in English, chosen by a closed code; the server sends no text.
 */
export const PROVIDER_AUTH_FAILURE = "Agora could not authenticate with the model provider";
