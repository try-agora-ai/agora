// Spike #1229: reads a session log (stdin or a file) and prints the measured numbers as JSON.
import { readFile } from "node:fs/promises";
import { summarize } from "../src/spike-metrics.mjs";

const [file, realtimeModel] = process.argv.slice(2);
const text = file && file !== "-" ? await readFile(file, "utf8") : await new Response(process.stdin).text();
const prices = JSON.parse(await readFile(new URL("../prices.json", import.meta.url), "utf8"));
const lines = text.split("\n").map((line) => line.replace(/^.*?(metric \{)/, "$1"));
process.stdout.write(`${JSON.stringify(summarize(lines, prices, { realtimeModel }), null, 2)}\n`);
