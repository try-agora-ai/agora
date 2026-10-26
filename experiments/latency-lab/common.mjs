import { appendFileSync } from "node:fs";
export const epoch = () => performance.timeOrigin + performance.now();
export const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export function record(file, value) {
  appendFileSync(file, `${JSON.stringify(value)}\n`);
}
export function percentiles(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (p) => sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)] ?? null;
  return { n: sorted.length, p50: at(0.5), p95: at(0.95), p99: at(0.99) };
}

export function print(value) {
  process.stdout.write(`${value}\n`);
}
export function warn(value) {
  process.stderr.write(`${value instanceof Error ? value.stack : String(value)}\n`);
}
