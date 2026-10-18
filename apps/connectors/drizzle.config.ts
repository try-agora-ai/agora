import { defineConfig } from "drizzle-kit";

// Drizzle Kit only generates the SQL (`bun run db:generate`); the service applies it at startup with the project's own
// runner (ADR-0003), which reads the .sql files of this folder and ignores `meta/`.
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  out: "./migrations",
});
