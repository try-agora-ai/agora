import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("../", import.meta.url));

export function verificationSteps(files) {
  files = files.filter((file) => !file.endsWith(".md"));
  const pkg = JSON.parse(readFileSync(`${repoRoot}/package.json`, "utf8"));
  const steps = [
    { name: "static", command: ["bash", "-c", pkg.scripts.verify.split(" && bun run typecheck")[0]] },
    { name: "typecheck", command: ["bun", "run", "typecheck"] },
  ];
  for (const parent of ["apps", "packages"]) {
    for (const entry of readdirSync(`${repoRoot}/${parent}`, { withFileTypes: true })) {
      const dir = `${parent}/${entry.name}`;
      if (!entry.isDirectory() || !files.some((file) => file.startsWith(`${dir}/`))) continue;
      const workspace = JSON.parse(readFileSync(`${repoRoot}/${dir}/package.json`, "utf8"));
      if (workspace.scripts?.test) {
        steps.push({ name: `test ${dir}`, command: ["bun", "run", "--filter", workspace.name, "test"] });
      }
    }
  }
  const touches = (pattern) => files.some((file) => pattern.test(file));
  if (touches(/^(scripts\/|e2e\/support\/|experiments\/latency-lab\/)/)) {
    steps.push({ name: "test:scripts", command: ["bun", "run", "test:scripts"] });
  }
  if (touches(/^rust\//)) {
    steps.push({
      name: "rust",
      command: [
        "bash",
        "-c",
        'cd rust && C=$(command -v cargo || echo "$HOME/.config/agora/orchestrator/cargo.sh") && "$C" fmt --all -- --check && "$C" clippy --workspace --all-targets --locked -- -D warnings && "$C" test --workspace --locked',
      ],
    });
  }
  if (touches(/^architecture\//)) {
    steps.push({ name: "architecture", command: ["bun", "run", "arch:validate"] });
  }
  if (touches(/Dockerfile|nginx|^scripts\/smoke/)) {
    steps.push({ name: "images", command: ["./scripts/smoke-images.sh"] });
  }
  const specs = files.filter((file) => /^e2e\/.*\.spec\.ts$/.test(file) && existsSync(`${repoRoot}/${file}`));
  if (specs.length) {
    steps.push({ name: "e2e", command: ["bun", "run", "test:e2e", ...specs.map((file) => file.slice(4))] });
  }
  return steps;
}

export function changedFiles(cwd = repoRoot) {
  const commands = [
    ["diff", "--name-only", "--no-renames", "-z", "origin/development...HEAD"],
    ["diff", "--name-only", "--no-renames", "-z", "HEAD"],
    ["ls-files", "--others", "--exclude-standard", "-z"],
  ];
  return [
    ...new Set(
      commands.flatMap((args) => execFileSync("git", args, { cwd, encoding: "utf8" }).split("\0").filter(Boolean)),
    ),
  ].sort();
}

export function runSteps(steps) {
  const lines = [];
  let ok = true;
  for (const { name, command } of steps) {
    console.log(`== ${name}`);
    const start = performance.now();
    const result = spawnSync(command[0], command.slice(1), { cwd: repoRoot, stdio: "inherit" });
    const passed = result.status === 0;
    if (result.error) console.error(result.error.message);
    ok &&= passed;
    lines.push(`${passed ? "ok  " : "FAIL"} ${name} (${Math.floor((performance.now() - start) / 1000)}s)`);
  }
  return { ok, lines };
}

if (import.meta.main) {
  execFileSync("git", ["fetch", "-q", "origin", "development"], { cwd: repoRoot, stdio: "inherit" });
  const files = changedFiles();
  const result = runSteps(verificationSteps(files));
  console.log(`\nQUICK_VERIFY changed files: ${files.length}\n${result.lines.join("\n")}`);
  console.log(result.ok ? "QUICK_VERIFY_OK" : "QUICK_VERIFY_FAIL");
  process.exitCode = result.ok ? 0 : 1;
}
