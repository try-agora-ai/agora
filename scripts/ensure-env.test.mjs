import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const EXAMPLE = "# Ports\nPOSTGRES_PORT=5432\nREDIS_PORT=6379\n\n# API\nPORT=3000\n";

// The script finds .env and .env.example next to its own folder, so a copy in a temporary checkout never touches
// this repository's .env.
function ensureEnvIn(files) {
  const root = mkdtempSync(join(tmpdir(), "agora-ensure-env-"));
  mkdirSync(join(root, "scripts"));
  copyFileSync(new URL("./ensure-env.mjs", import.meta.url), join(root, "scripts", "ensure-env.mjs"));
  for (const [name, content] of Object.entries(files)) writeFileSync(join(root, name), content);
  try {
    const result = spawnSync(process.execPath, [join(root, "scripts", "ensure-env.mjs")], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return { env: readFileSync(join(root, ".env"), "utf8"), stdout: result.stdout };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// fails if: a missing .env is not created, or is created with anything but .env.example
test("a missing .env is created as a copy of .env.example", () => {
  const { env, stdout } = ensureEnvIn({ ".env.example": EXAMPLE });

  assert.equal(env, EXAMPLE);
  assert.equal(stdout, "[env] .env created from .env.example\n");
});

// fails if: a value already set is overwritten, a line is reordered or dropped, or a missing variable is not appended
test("an existing .env gets only the missing variables appended, and its own lines stay as they were", () => {
  const current = "# mine\nREDIS_PORT=6383\nPORT=\nEXTRA=kept";

  const { env, stdout } = ensureEnvIn({ ".env.example": EXAMPLE, ".env": current });

  assert.equal(env, "# mine\nREDIS_PORT=6383\nPORT=\nEXTRA=kept\n\n# Added from .env.example\nPOSTGRES_PORT=5432\n");
  assert.equal(stdout, "[env] variables added to .env: POSTGRES_PORT\n");
});

// fails if: a complete .env is rewritten, even with the same content
test("a .env that already has every variable is left byte for byte as it was", () => {
  const current = "PORT=3004\nREDIS_PORT=6383\nPOSTGRES_PORT=5436";

  const { env, stdout } = ensureEnvIn({ ".env.example": EXAMPLE, ".env": current });

  assert.equal(env, current);
  assert.equal(stdout, "");
});
