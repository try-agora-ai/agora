import type { ApiFailure } from "./api.ts";

const TEXT: Record<Exclude<ApiFailure, "unauthenticated">, string> = {
  unreachable: "Agora couldn't connect. Check your connection and try again.",
  unavailable: "Agora couldn't load this.",
  // #652: the API names no service: which one was down is for the log, not the person.
  library_unavailable: "The Library is unavailable right now.",
  unexpected: "Agora received an unexpected response.",
};

export const readFailureText = (failure: Exclude<ApiFailure, "unauthenticated">) => TEXT[failure];
