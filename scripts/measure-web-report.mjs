export function median(samples) {
  if (!samples.length || samples.some((value) => !Number.isFinite(value))) {
    throw new Error("Expected nonempty finite observations");
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function formatTable(rows) {
  return [
    "| Metric | Profile | Median (n=5) | Goal |",
    "| --- | --- | ---: | --- |",
    ...rows.map((row) => {
      if (!row.manual && row.samples?.length !== 5) throw new Error("Expected exactly five observations per metric");
      const value = row.manual ?? `${median(row.samples).toFixed(row.unit === "score" ? 3 : 1)} ${row.unit}`;
      return `| ${row.label} | ${row.profile} | ${value} | ${row.goal} |`;
    }),
  ].join("\n");
}
