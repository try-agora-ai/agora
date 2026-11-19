// `node scripts/e2e-shards.mjs <shard> <total>` (#1086): the spec files of one shard of the journeys in ci.yml, as
// Playwright filters. Playwright's own --shard splits by test count, and the counts lie about time: the 64 quick tests of
// library-reflow filled a shard while another got none. Here each spec goes whole, slowest first, to the shard with the
// least measured time so far. The measures are the seconds of each spec in a real run, in e2e/durations.json.
import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { E2E_PREREQUISITES } from "./ci-plan.mjs";

/**
 * @param {string[]} specs every spec file to run
 * @param {Record<string, number>} durations seconds per spec; a spec with no measure counts as the slowest measured one,
 *   so a new journey lands on a light shard instead of being left out
 * @param {number} total shards
 * @param {Record<string, string[]>} [prerequisites] specs that use the data of others on the same stack: each goes with
 *   them, after them, and the group is weighed as one
 * @returns {string[][]} the specs of each shard, in the order they were placed
 */
export function e2eShards(specs, durations, total, prerequisites = {}) {
  const unmeasured = Math.max(0, ...Object.values(durations));
  const cost = (spec) => durations[spec] ?? unmeasured;
  const grouped = new Set();
  const groups = [];
  for (const spec of specs) {
    const before = (prerequisites[spec] ?? []).filter((each) => specs.includes(each));
    if (before.length === 0) continue;
    groups.push([...before, spec]);
    for (const each of [...before, spec]) grouped.add(each);
  }
  const units = [...groups, ...specs.filter((spec) => !grouped.has(spec)).map((spec) => [spec])].map((unit) => ({
    unit,
    seconds: unit.reduce((sum, spec) => sum + cost(spec), 0),
  }));
  if (total > units.length) throw new Error(`${total} shards for ${units.length} spec(s): a shard would run nothing`);
  units.sort((a, b) => b.seconds - a.seconds || a.unit[0].localeCompare(b.unit[0]));
  const shards = Array.from({ length: total }, () => ({ specs: [], seconds: 0 }));
  for (const { unit, seconds } of units) {
    const lightest = shards.reduce((best, each) => (each.seconds < best.seconds ? each : best));
    lightest.specs.push(...unit);
    lightest.seconds += seconds;
  }
  return shards.map(({ specs }) => specs);
}

/** The shards of this repository's journeys, every spec Playwright finds under e2e/, in folders too. */
export function specsOf(root, total, prerequisites = E2E_PREREQUISITES) {
  const specs = globSync("**/*.spec.ts", { cwd: join(root, "e2e") });
  const durations = JSON.parse(readFileSync(join(root, "e2e/durations.json"), "utf8"));
  return e2eShards(specs, durations, total, prerequisites);
}

if (import.meta.main) {
  const [shard, total] = process.argv.slice(2).map(Number);
  if (!(shard >= 1 && shard <= total)) {
    console.error("Usage: node scripts/e2e-shards.mjs <shard> <total>, with 1 <= shard <= total");
    process.exit(2);
  }
  const root = fileURLToPath(new URL("../", import.meta.url));
  // A Playwright filter is a pattern on the path: the leading slash keeps metis-tab from also matching metis-skill-tab.
  console.log(
    specsOf(root, total)
      [shard - 1].map((spec) => `/${spec}`)
      .join(" "),
  );
}
