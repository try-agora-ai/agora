import { defineConfig } from "vitest/config";

// The meeting gateway has no database and no Valkey: its tests run against fakes of the meeting, the call's room and
// the API, with nothing to prepare. No test opens the real meeting page (#1243).
export default defineConfig({ test: { include: ["src/**/*.test.ts"] } });
