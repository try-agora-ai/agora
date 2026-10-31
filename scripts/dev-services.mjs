// The services `bun run dev` supervises.
import { resolve } from "node:path";

const SERVICES = [
  { name: "@agora/api", dir: "apps/api" },
  { name: "@agora/web", dir: "apps/web" },
  { name: "@agora/run-worker", dir: "apps/run-worker" },
];

// #652: `bun run dev:library` adds the Connectors; the Core and the vault, in Rust, run in containers of compose.yaml.
const LIBRARY_SERVICES = [{ name: "@agora/connectors", dir: "apps/connectors" }];

/**
 * Each service as the command that starts it. With DEV_RUN_WORKER=false the run worker is left out, to run it in a
 * terminal of its own: the demo's step 5 restarts it alone (#23), and the supervisor ends everything when one falls.
 * With `library`, the Library's services that run from source too (#652).
 * @param {Record<string, string | undefined>} env
 * @param {{ library?: boolean }} [options]
 */
export function devServices(env, { library = false } = {}) {
  return (
    [...SERVICES, ...(library ? LIBRARY_SERVICES : [])]
      .filter(({ name }) => name !== "@agora/run-worker" || env.DEV_RUN_WORKER !== "false")
      // `--cwd` and not `--filter`: `--filter` runs the script under Bun's multi-package runner, which prefixes every
      // line and adds status lines of its own.
      .map(({ name, dir }) => ({ name, command: "bun", args: ["run", "--cwd", dir, "dev"] }))
  );
}

/**
 * #652: why `bun run dev:library` does not start, or `null`. A worktree on the main checkout's infrastructure
 * (`COMPOSE_FILE`, set by `bun run worktree:env`) is refused: starting the Library's containers there with this
 * checkout's compose.yaml recreates the services the other checkouts use, and with the main checkout's file the Core
 * and the vault would be built from its code, not this one's.
 * @param {Record<string, string | undefined>} env
 * @param {string} root this checkout's directory
 */
export function libraryRefusal(env, root) {
  if (!env.COMPOSE_FILE || resolve(root, env.COMPOSE_FILE) === resolve(root, "compose.yaml")) return null;
  return (
    "`bun run dev:library` needs this checkout's own infrastructure: this .env uses the main checkout's " +
    `(${env.COMPOSE_FILE}), whose services other checkouts share. Run \`bun run worktree:env --own-infra\`, then ` +
    "`bun run dev:library` again."
  );
}
