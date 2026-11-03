import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { REQUIRED_SECTIONS } from "./check-pr-body.mjs";

function fixture(t) {
  const root = execFileSync("bash", ["-c", "mktemp -d"], { encoding: "utf8" }).trim();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(new URL(".", import.meta.url), join(root, "scripts"), { recursive: true });
  symlinkSync(fileURLToPath(new URL("../node_modules", import.meta.url)), join(root, "node_modules"));
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
  const write = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  git("init", "-q", "-b", "development");
  git("config", "user.name", "PR size test");
  git("config", "user.email", "pr-size@example.test");
  write("source.txt", "before\n".repeat(200));
  write("skills-lock.json", JSON.stringify({ skills: { vendor: {} } }));
  git("add", "scripts", "source.txt", "skills-lock.json");
  git("commit", "-qm", "chore: seed the fixture");
  git("switch", "-qc", "chore/592-size");
  return {
    git,
    write,
    eventRun(base, head, body = "", login = "author") {
      write(
        "event.json",
        JSON.stringify({ pull_request: { body, user: { login }, base: { sha: base }, head: { sha: head } } }),
      );
      return spawnSync(process.execPath, ["scripts/check-pr-size.mjs"], {
        cwd: root,
        encoding: "utf8",
        env: { ...process.env, GITHUB_EVENT_PATH: join(root, "event.json") },
      });
    },
    run(reason = "") {
      const body = REQUIRED_SECTIONS.map((title) =>
        title === "Critérios de aceite"
          ? `## ${title}\n\n| Critério | Estado | Prova |\n| --- | --- | --- |\n| Limite | Verificado | node --test |`
          : `## ${title}\n\nNada.`,
      ).join("\n\n");
      // These cases are about the size: no issue to read on GitHub, and no review of the paths they use to fill the diff.
      write("body.md", `${body}\n\n${reason}\n\nSem issue associada: fixture of the size check\n`);
      return spawnSync(
        process.execPath,
        ["scripts/check-pr.mjs", "body.md", "--base", "development", "--before-review"],
        {
          cwd: root,
          encoding: "utf8",
          env: { ...process.env, GITHUB_EVENT_PATH: "" },
        },
      );
    },
  };
}

// fails if: automation reaches the size calculation instead of being exempted
test("automation pull requests skip the size check before reading the diff", (t) => {
  const f = fixture(t);
  for (const login of ["dependabot[bot]", "renovate[bot]"]) {
    const result = f.eventRun(undefined, undefined, "", login);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(result.stdout, `check:pr-size: skipped, opened by automation (${login})\n`);
  }
});

// fails if: check:pr does not count additions and deletions or does not enforce the 400-line limit
test("401 non-generated changed lines are refused with the limit and exception syntax", (t) => {
  const f = fixture(t);
  f.write("source.txt", "after\n".repeat(201));
  f.git("add", "source.txt");
  f.git("commit", "-qm", "chore: change the source");
  const result = f.run();
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /401.*400/);
  assert.match(result.stderr, /PR grande:.*three words/);
});

// fails if: any generated category is charged against the author's review budget
test("1000 lines in each generated category pass without an exception", async (t) => {
  for (const path of [
    "packages/domain/migrations/meta/0001_snapshot.json",
    "bun.lock",
    "capture.png",
    "image.svg",
    "apps/web/src/components/ui/button.tsx",
    ".agents/skills/vendor/SKILL.md",
    "skills-lock.json",
  ]) {
    await t.test(path, (t) => {
      const f = fixture(t);
      f.write(
        path,
        path === "skills-lock.json"
          ? `${JSON.stringify({ skills: {} })}${"\n".repeat(999)}`
          : "generated\n".repeat(1000),
      );
      f.git("add", path);
      f.git("commit", "-qm", "chore: update generated files");
      const result = f.run();
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.match(result.stdout, /check:pr-size: 0 non-generated changed lines/);
    });
  }
});

// fails if: 400 is rejected, names are split on whitespace, or our own skills are treated as installed
test("400 authored lines pass and the next line in an uninstalled skill is refused", (t) => {
  const f = fixture(t);
  f.write("a\tfile with\nnewlines.txt", "authored\n".repeat(400));
  f.git("add", "a\tfile with\nnewlines.txt");
  f.git("commit", "-qm", "chore: add authored lines");
  const accepted = f.run();
  assert.equal(accepted.status, 0, accepted.stdout + accepted.stderr);
  assert.match(accepted.stdout, /check:pr-size: 400 non-generated changed lines/);
  f.write(".agents/skills/ours/SKILL.md", "authored\n");
  f.git("add", ".agents/skills/ours/SKILL.md");
  f.git("commit", "-qm", "chore: add our skill");
  assert.equal(f.run().status, 1);
});

// fails if: CI counts the checkout instead of the event head or counts changes made only to the base
test("the event head is compared with the merge base even after development advances", (t) => {
  const f = fixture(t);
  f.write("source.txt", "after\n".repeat(201));
  f.git("add", "source.txt");
  f.git("commit", "-qm", "chore: change the source");
  const head = f.git("rev-parse", "HEAD").trim();
  f.git("switch", "-q", "development");
  f.write("unrelated.txt", "base only\n".repeat(500));
  f.git("add", "unrelated.txt");
  f.git("commit", "-qm", "chore: advance the base");
  const base = f.git("rev-parse", "HEAD").trim();
  const refused = f.eventRun(base, head);
  assert.equal(refused.status, 1, refused.stderr);
  assert.match(refused.stderr, /401.*400/);
  assert.equal(f.eventRun(base, head, "PR grande: atualização indivisível das referências").status, 0);
  f.git("switch", "-q", "chore/592-size");
  assert.match(f.run().stderr, /401.*400/);
});

// fails if: removing an installed skill from the lock makes its files count as authored
test("installed skills removed from the head lock remain generated", (t) => {
  const f = fixture(t);
  f.write("skills-lock.json", JSON.stringify({ skills: {} }));
  f.write(".agents/skills/vendor/reference.md", "generated\n".repeat(1000));
  f.git("add", "skills-lock.json", ".agents/skills/vendor/reference.md");
  f.git("commit", "-qm", "chore: update installed skills");
  assert.equal(f.run().status, 0);
});

// fails if: skills newly installed on the head are not excluded
test("installed skills added to the head lock are generated", (t) => {
  const f = fixture(t);
  f.write("skills-lock.json", JSON.stringify({ skills: { newcomer: {} } }));
  f.write(".agents/skills/newcomer/reference.md", "generated\n".repeat(1000));
  f.git("add", "skills-lock.json", ".agents/skills/newcomer/reference.md");
  f.git("commit", "-qm", "chore: install a skill");
  assert.equal(f.run().status, 0);
});

// fails if: an explicit reason is refused or an empty, hidden or inline exception bypasses the limit
test("the same 401 lines pass only with a visible exception and a meaningful three-word reason", (t) => {
  const f = fixture(t);
  f.write("source.txt", "after\n".repeat(201));
  f.git("add", "source.txt");
  f.git("commit", "-qm", "chore: change the source");
  for (const reason of [
    "PR grande: atualização indivisível das referências",
    "- PR grande: atualização indivisível das referências",
  ]) {
    const result = f.run(reason);
    assert.equal(result.status, 0, result.stdout + result.stderr);
  }
  for (const reason of [
    "PR grande:",
    "PR grande: <motivo>",
    "PR grande: ajuste necessário",
    "PR grande: referências indivisíveis",
    "<!-- PR grande: atualização indivisível das referências -->",
    "<!--\nPR grande: atualização indivisível das referências\n-->",
    "Texto PR grande: atualização indivisível das referências",
  ]) {
    assert.equal(f.run(reason).status, 1, reason);
  }
});
