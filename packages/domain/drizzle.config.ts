import { defineConfig } from "drizzle-kit";

// O Drizzle Kit só gera o SQL (`pnpm db:generate`). Quem aplica é o aplicador do projeto
// (`pnpm db:migrate`), que lê os arquivos .sql desta pasta e ignora `meta/`.
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/schema.ts",
  out: "./migrations",
});
