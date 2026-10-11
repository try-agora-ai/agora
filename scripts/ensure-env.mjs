// Garante que o .env local tem todas as variáveis do .env.example.
// Cria o arquivo se não existir e acrescenta as que faltam; nunca altera um valor já definido.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { parseEnv } from "node:util";

const root = new URL("../", import.meta.url);
const examplePath = new URL(".env.example", root);
const envPath = new URL(".env", root);

export function ensureEnv() {
  const example = readFileSync(examplePath, "utf8");
  if (!existsSync(envPath)) {
    writeFileSync(envPath, example);
    console.log("[env] .env criado a partir do .env.example");
    return;
  }
  const current = readFileSync(envPath, "utf8");
  const defined = parseEnv(current);
  const missing = Object.entries(parseEnv(example)).filter(([name]) => !(name in defined));
  if (missing.length === 0) return;
  const lines = missing.map(([name, value]) => `${name}=${value}`);
  const separator = current.endsWith("\n") ? "" : "\n";
  writeFileSync(envPath, `${current}${separator}\n# Acrescentado a partir do .env.example\n${lines.join("\n")}\n`);
  console.log(`[env] variáveis acrescentadas ao .env: ${missing.map(([name]) => name).join(", ")}`);
}

if (import.meta.main) ensureEnv();
