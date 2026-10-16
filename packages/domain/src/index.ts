// Public API of the package. The apps import from here, never from internal files.
export { createBetterAuthIdentity } from "./adapters/better-auth/better-auth-identity.ts";
export { createDevIdentity } from "./adapters/better-auth/dev-identity.ts";
export type { Deps } from "./deps.ts";
export { type Greeting, greet } from "./modules/example/index.ts";
export { checkHealth, type HealthReport } from "./modules/health/index.ts";
export {
  createWorkspace,
  getMe,
  getWorkspace,
  type Me,
  resolveViewer,
  type Viewer,
  type WorkspaceView,
} from "./modules/identity/index.ts";
export {
  addRoomMember,
  changeMemberRole,
  createRoom,
  followRoom,
  getRoom,
  listRoomCandidates,
  listRoomEvents,
  listRooms,
  postMessage,
  type RoomDetail,
  type RoomEvent,
  type RoomFollow,
  type RoomView,
  removeRoomMember,
  renewPresence,
  signalTyping,
} from "./modules/rooms/index.ts";
export type { AuthContext } from "./platform/auth-context.ts";
export { systemClock } from "./platform/clock.ts";
export { closeDb, createDb } from "./platform/db/create-db.ts";
export { applyMigrations, ensureDatabase } from "./platform/db/migrate.ts";
export { createJsonLogger, errorFields, type Logger } from "./platform/logger.ts";
export { createRedis } from "./platform/redis.ts";
