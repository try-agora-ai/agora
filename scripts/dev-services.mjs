// The services `bun run dev` supervises.

const SERVICES = [
  { name: "@agora/api", dir: "apps/api" },
  { name: "@agora/web", dir: "apps/web" },
  { name: "@agora/run-worker", dir: "apps/run-worker" },
];

/**
 * Each service as the command that starts it. With DEV_RUN_WORKER=false the run worker is left out, to run it in a
 * terminal of its own: the demo's step 5 restarts it alone (#23), and the supervisor ends everything when one falls.
 * @param {Record<string, string | undefined>} env
 */
export function devServices(env) {
  return (
    SERVICES.filter(({ name }) => name !== "@agora/run-worker" || env.DEV_RUN_WORKER !== "false")
      // `--cwd` and not `--filter`: `--filter` runs the script under Bun's multi-package runner, which prefixes every
      // line and adds status lines of its own.
      .map(({ name, dir }) => ({ name, command: "bun", args: ["run", "--cwd", dir, "dev"] }))
  );
}
