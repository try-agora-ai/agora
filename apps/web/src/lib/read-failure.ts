import type { ApiFailure } from "./api.ts";

const TEXT: Record<Exclude<ApiFailure, "unauthenticated">, string> = {
  unreachable: "Agora couldn't connect. Check your connection and try again.",
  unavailable: "Agora couldn't load this.",
  unexpected: "Agora received an unexpected response.",
};

export const readFailureText = (failure: Exclude<ApiFailure, "unauthenticated">) => TEXT[failure];
