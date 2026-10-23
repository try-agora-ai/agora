import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { emit } from "./output.ts";
import { Secrets } from "./secrets.ts";

// #260: everything the proof's commands write goes out by `emit`, cleaned with the registry of the run's secrets.

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "agora-proof-output-"));
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

// fails if: a file the command writes, the `--report`, is written as given instead of cleaned of the run's secrets
it("a file is written without any of the run's secrets", () => {
  const secrets = new Secrets(["first\nsecondcanary"]);
  const file = join(home, "report.md");

  emit(secrets, { file }, "a: first\nsecondcanary, b: secondcanary, c: Bearer ya29.unknowncanary\n");

  expect(readFileSync(file, "utf8")).toBe("a: :secret, b: :secret, c: Bearer :secret\n");
});

// fails if: the terminal is written as given instead of cleaned of the run's secrets (the reviewer's round 4:
// `process.stderr.write(text)` in place of the cleaned text kept every test green)
it.each(["stdout", "stderr"] as const)("%s is written without any of the run's secrets", (to) => {
  const secrets = new Secrets(["registeredcanary"]);
  const written: unknown[] = [];
  const write = vi.spyOn(process[to], "write").mockImplementation((chunk) => {
    written.push(chunk);
    return true;
  });
  try {
    emit(secrets, to, "a: registeredcanary, b: Bearer ya29.unknowncanary\n");
  } finally {
    write.mockRestore();
  }

  expect(written).toEqual(["a: :secret, b: Bearer :secret\n"]);
});

// fails if: a source of the proof writes to the terminal or to a file but by `emit` (or, for the token a login keeps,
// by `saveSecret`): what it writes would leave uncleaned (the reviewer's round 3)
it("no source of the proof writes but through the output", () => {
  const folder = new URL("./", import.meta.url);
  const sources = readdirSync(folder).filter((name) => name.endsWith(".ts") && !name.includes(".test."));
  const writing = sources.filter((name) => {
    if (name === "output.ts") return false;
    const text = readFileSync(new URL(name, folder), "utf8");
    return /\bconsole\.|\bprocess\.(?:stdout|stderr)\b|\b(?:write|append)File(?:Sync)?\b|\bcreateWriteStream\b|\bwriteSync\b|node:fs\/promises/.test(
      text,
    );
  });

  expect(sources).toEqual(expect.arrayContaining(["login.ts", "main.ts", "output.ts"]));
  expect(writing).toEqual([]);
});
