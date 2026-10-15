import { defineConfig } from "drizzle-kit";

// Drizzle Kit only generates the SQL (`bun run db:generate`). The project's own runner applies it
// (`bun run db:migrate`): it reads the .sql files in this folder and ignores `meta/`.
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/schema.ts",
  out: "./migrations",
});
