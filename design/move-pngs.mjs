// Shared by the design/*/build.mjs generators: moves the PNGs pen.dev exported to a temporary directory into the
// versioned png/ folder. The temporary directory may sit on another filesystem (a tmpfs TMPDIR), where renameSync
// fails with EXDEV (#216), so each file is copied to a staging directory inside the target first, and only renamed
// over the versioned PNG once every new one exists: an export that fails halfway leaves the old PNGs as they were.
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";

// `files` pairs each file the export was asked for with its name in `dir`: the caller lists what it expects, not what
// pen.dev wrote, because pen.dev can exit 0 with PNGs missing (#224). If any is missing, nothing in `dir` changes.
// With `replace`, `dir` ends with exactly these PNGs: the others are removed (subdirectories are kept). The export
// directory is always removed.
export function movePngs(exportDir, dir, files, { replace = false } = {}) {
  const exported = new Set(readdirSync(exportDir));
  const missing = files.map(([from]) => from).filter((from) => !exported.has(from));
  if (missing.length > 0) {
    rmSync(exportDir, { recursive: true, force: true });
    throw new Error(`the export is missing ${missing.join(", ")}`);
  }
  mkdirSync(dir, { recursive: true });
  const staging = mkdtempSync(join(dir, ".export-"));
  try {
    for (const [from, to] of files) copyFileSync(join(exportDir, from), join(staging, to));
    const names = new Set(files.map(([, to]) => to));
    if (replace)
      for (const old of readdirSync(dir)) if (old.endsWith(".png") && !names.has(old)) rmSync(join(dir, old));
    for (const name of names) renameSync(join(staging, name), join(dir, name));
  } finally {
    rmSync(staging, { recursive: true, force: true });
    rmSync(exportDir, { recursive: true, force: true });
  }
}
