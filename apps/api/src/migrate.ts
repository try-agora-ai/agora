import { createJsonLogger } from "@agora/domain";
import { runMigrations } from "./run-migrations.ts";

// Migrations command for the API database: `bun run db:migrate`, and `node dist/migrate.mjs` in the image.
process.exitCode = await runMigrations(createJsonLogger());
