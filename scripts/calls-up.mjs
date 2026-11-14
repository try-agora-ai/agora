// #1043: the meeting bot (Attendee) for local development, so agents can join a Google Meet call from `bun run dev`.
// Generates Attendee's own keys once, starts its containers (profile `calls`), creates its API key and webhook secret
// on the first run and writes them, with where its webhooks go, to .env. No secret is printed.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const envFile = fileURLToPath(new URL("../.env", import.meta.url));

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: root, encoding: "utf8", ...options });
  if (result.status !== 0) {
    console.error(`[calls] failed: ${command} ${args.slice(0, 4).join(" ")}…`);
    if (result.stderr) console.error(result.stderr.slice(-2000));
    process.exit(result.status ?? 1);
  }
  return result.stdout;
}

const text = existsSync(envFile) ? readFileSync(envFile, "utf8") : "";
const env = Object.fromEntries(
  text
    .split("\n")
    .filter((line) => /^[A-Z0-9_]+=/.test(line))
    .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
);
const updates = {};

// Attendee's Django secret and the Fernet key it encrypts its stored credentials with.
if (!env.ATTENDEE_DJANGO_SECRET_KEY) updates.ATTENDEE_DJANGO_SECRET_KEY = randomBytes(36).toString("base64url");
if (!env.ATTENDEE_CREDENTIALS_ENCRYPTION_KEY)
  // Fernet wants the padded url-safe base64 of 32 bytes.
  updates.ATTENDEE_CREDENTIALS_ENCRYPTION_KEY = randomBytes(32)
    .toString("base64")
    .replaceAll("+", "-")
    .replaceAll("/", "_");
const composeEnv = { ...process.env, ...env, ...updates };

console.log("[calls] starting Attendee (the first build takes minutes)…");
run("docker", ["compose", "up", "-d", "--wait", "postgres", "redis"], { env: composeEnv, stdio: "inherit" });
run("docker", ["compose", "--profile", "calls", "up", "-d", "attendee"], { env: composeEnv, stdio: "inherit" });

const port = env.ATTENDEE_PORT || "8100";
for (let tries = 0; ; tries += 1) {
  const ok = await fetch(`http://localhost:${port}/`).then(
    (response) => response.status < 500,
    () => false,
  );
  if (ok) break;
  if (tries > 120) {
    console.error("[calls] Attendee did not answer in 2 minutes: see `docker compose logs attendee`");
    process.exit(1);
  }
  await new Promise((resolve) => setTimeout(resolve, 1000));
}

if (!env.MEETING_BOT_TOKEN || !env.MEETING_BOT_WEBHOOK_SECRET) {
  // A project of its own, its API key and its webhook secret, created inside Attendee; only the two values come out.
  const bootstrap = [
    "import base64",
    "from accounts.models import Organization",
    "from bots.models import ApiKey, Project, WebhookSecret",
    "org, _ = Organization.objects.get_or_create(name='Agora local')",
    "project, _ = Project.objects.get_or_create(name='Agora local', organization=org)",
    "_, key = ApiKey.create(project=project, name='agora-dev')",
    "secret = project.webhook_secrets.first() or WebhookSecret.objects.create(project=project)",
    "print('AGORA_KEY=' + key)",
    "print('AGORA_SECRET=' + base64.b64encode(secret.get_secret()).decode())",
  ].join("\n");
  const out = run(
    "docker",
    ["compose", "--profile", "calls", "exec", "-T", "attendee", "python", "manage.py", "shell", "-c", bootstrap],
    { env: composeEnv },
  );
  const value = (name) => out.match(new RegExp(`^${name}=(.+)$`, "m"))?.[1]?.trim();
  updates.MEETING_BOT_TOKEN = value("AGORA_KEY");
  updates.MEETING_BOT_WEBHOOK_SECRET = value("AGORA_SECRET");
  if (!updates.MEETING_BOT_TOKEN || !updates.MEETING_BOT_WEBHOOK_SECRET) {
    console.error("[calls] could not create Attendee's API key");
    process.exit(1);
  }
}
if (!env.MEETING_BOT_URL) updates.MEETING_BOT_URL = `http://localhost:${port}`;
// The bots run in containers: the API on the host is host.docker.internal to them.
if (!env.MEETING_BOT_WEBHOOK_URL)
  updates.MEETING_BOT_WEBHOOK_URL = `http://host.docker.internal:${env.PORT || "3000"}/internal/meeting-bot/webhooks`;
// #1043 (voice latency): the bots open their realtime audio socket to the API too, over ws:// (development only: the
// compose sets AGORA_ALLOW_WS_AUDIO for Attendee's patch).
if (!env.MEETING_BOT_AUDIO_URL)
  updates.MEETING_BOT_AUDIO_URL = `ws://host.docker.internal:${env.PORT || "3000"}/internal/meeting-bot/audio`;
if (!env.PROACTIVITY_CLASSIFIER_MODEL) updates.PROACTIVITY_CLASSIFIER_MODEL = "gpt-6-luna";

if (Object.keys(updates).length > 0) {
  const block = Object.entries(updates)
    .map(([name, value]) => `${name}=${value}`)
    .join("\n");
  writeFileSync(
    envFile,
    `${text.replace(/\n*$/, "\n")}\n# #1043: agents in Google Meet calls (bun run calls:up)\n${block}\n`,
  );
  console.log(`[calls] wrote to .env: ${Object.keys(updates).join(", ")}`);
}

run("docker", ["compose", "--profile", "calls", "up", "-d", "attendee-bots"], {
  env: { ...composeEnv, ...updates },
  stdio: "inherit",
});
console.log(`[calls] Attendee is up at http://localhost:${port}. Start (or restart) \`bun run dev\` to use calls.`);
