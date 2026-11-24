// Gathers the Drizzle tables of every module (`modules/<module>/<module>.schema.ts`).
// It is the input of `drizzle-kit generate` and the `schema` of the Drizzle client.
// The migrations control table belongs to the runner.

export * from "./modules/agents/agents.schema.ts";
export * from "./modules/billing/billing.schema.ts";
export * from "./modules/billing/usage-event.schema.ts";
export * from "./modules/calls/calls.schema.ts";
export * from "./modules/identity/identity.schema.ts";
export * from "./modules/library/library.schema.ts";
export * from "./modules/memory/collection-digest.schema.ts";
export * from "./modules/memory/memory.schema.ts";
export * from "./modules/memory/propagation.schema.ts";
export * from "./modules/notifications/notifications.schema.ts";
export * from "./modules/onboarding/onboarding.schema.ts";
export * from "./modules/rooms/rooms.schema.ts";
export * from "./modules/routines/routines.schema.ts";
export * from "./modules/runs/reply-rating.schema.ts";
export * from "./modules/runs/runs.schema.ts";
export * from "./modules/security/security.schema.ts";
export * from "./modules/storage/storage.schema.ts";
