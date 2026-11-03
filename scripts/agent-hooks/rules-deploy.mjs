import { programIndex, readArgs } from "./rules-shared.mjs";

// ADR-0087: production is the founder's. A deploy with no literal environment is refused too, since it acts on whatever
// is linked or on the default, and either may be production.

const PRODUCTION = /^(prod|production)$/i;
const PRODUCTION_FIX =
  "Name a non-production environment explicitly (for example `--environment staging`). Production changes are the founder's (ADR-0087).";
/** Railway commands that change nothing in an environment. Anything else has to name one (review of #817). */
const RAILWAY_READS = new Set([
  "",
  "logs",
  "status",
  "list",
  "whoami",
  "help",
  "version",
  "docs",
  "completion",
  "login",
  "logout",
  "open",
]);
/** These only change what this checkout points at, so they are free until they point at production. */
const RAILWAY_LINKS = new Set(["link", "unlink", "environment"]);
const RAILWAY_PROGRAM = /(^|\/)(railway|@railway\/cli(@[^/]*)?)$/;

function checkRailway(words) {
  const at = words.findIndex((word) => RAILWAY_PROGRAM.test(word.value));
  if (at === -1 || programIndex(words, words[at].value.split("/").pop()) === -1) return null;
  const { positional, values, given } = readArgs(words.slice(at + 1), ["e", "environment", "s", "service"]);
  if (given("help", "h")) return null;
  const verb = positional[0]?.value ?? "";
  if (RAILWAY_READS.has(verb)) return null;
  const environment = values("e", "environment")[0];
  const namesProduction = environment
    ? PRODUCTION.test(environment.value)
    : positional.some((word) => PRODUCTION.test(word.value));
  if (namesProduction) {
    return { reason: "this command changes the production environment on Railway.", fix: PRODUCTION_FIX };
  }
  if (RAILWAY_LINKS.has(verb)) return null;
  const isLiteral = environment && !environment.dynamic && !environment.value.startsWith("-");
  if (isLiteral) return null;
  return {
    reason: `\`railway ${verb}\` without a literal environment acts on whatever is linked, which may be production.`,
    fix: PRODUCTION_FIX,
  };
}

export function checkDeploy({ words }) {
  const railway = checkRailway(words);
  if (railway) return railway;
  for (const name of ["wrangler", "cf"]) {
    const at = programIndex(words, name);
    if (at === -1) continue;
    const { positional, values, given } = readArgs(words.slice(at + 1), ["e", "env", "branch"]);
    if (!positional.some((word) => word.value === "deploy") || given("help", "h", "dry-run")) continue;
    const environment = values("e", "env")[0];
    const branch = values("branch")[0];
    const named = environment && !environment.dynamic && !PRODUCTION.test(environment.value);
    const preview = branch && !branch.dynamic && !["main", "master", "production"].includes(branch.value);
    if (!named && !preview) {
      return {
        reason: `\`${name} deploy\` without a non-production target deploys to production.`,
        fix: PRODUCTION_FIX,
      };
    }
  }
  return null;
}
