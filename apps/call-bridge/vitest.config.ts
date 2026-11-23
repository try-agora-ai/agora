import { defineConfig } from "vitest/config";

// The bridge has no database and no Valkey: its tests run against fakes of the media server, the transcriber and the
// API, with nothing to prepare.
export default defineConfig({ test: { include: ["src/**/*.test.ts"] } });
