import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { movePngs } from "../design/move-pngs.mjs";

const scratch = (t) => {
  const root = mkdtempSync(join(tmpdir(), "move-pngs-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const exportDir = join(root, "export");
  const dir = join(root, "png");
  mkdirSync(exportDir);
  mkdirSync(dir);
  return { exportDir, dir };
};

const contents = (dir) =>
  Object.fromEntries(
    readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => [entry.name, readFileSync(join(dir, entry.name), "utf8")]),
  );

// fails if: the exported files are not renamed to their target names or the export directory is left behind
test("moves each exported PNG to its name and removes the export directory", (t) => {
  const { exportDir, dir } = scratch(t);
  writeFileSync(join(exportDir, "a1.png"), "new a");
  writeFileSync(join(exportDir, "b2.png"), "new b");
  writeFileSync(join(dir, "screen-a.png"), "old a");
  writeFileSync(join(dir, "other.png"), "old other");

  movePngs(exportDir, dir, [
    ["a1.png", "screen-a.png"],
    ["b2.png", "screen-b.png"],
  ]);

  assert.deepEqual(contents(dir), { "other.png": "old other", "screen-a.png": "new a", "screen-b.png": "new b" });
  assert.deepEqual(readdirSync(dir), ["other.png", "screen-a.png", "screen-b.png"]);
  assert.throws(() => readdirSync(exportDir), { code: "ENOENT" });
});

// fails if: replacing a set keeps a PNG the new export no longer has, or removes a subdirectory
test("with replace, removes the PNGs of the directory that the export no longer has", (t) => {
  const { exportDir, dir } = scratch(t);
  mkdirSync(join(dir, "components"));
  writeFileSync(join(dir, "components", "kept.png"), "nested");
  writeFileSync(join(dir, "gone.png"), "old gone");
  writeFileSync(join(dir, "button.png"), "old button");
  writeFileSync(join(exportDir, "button.png"), "new button");

  movePngs(exportDir, dir, [["button.png", "button.png"]], { replace: true });

  assert.deepEqual(contents(dir), { "button.png": "new button" });
  assert.deepEqual(contents(join(dir, "components")), { "kept.png": "nested" });
});

// fails if: a PNG is replaced before every expected one exists (#216: the old PNGs were deleted before the export),
// or the refusal does not name what is missing
test("an export missing an expected PNG is refused and leaves every versioned PNG as it was", (t) => {
  const { exportDir, dir } = scratch(t);
  writeFileSync(join(dir, "screen-a.png"), "old a");
  writeFileSync(join(dir, "screen-b.png"), "old b");
  writeFileSync(join(dir, "stale.png"), "old stale");
  writeFileSync(join(exportDir, "a1.png"), "new a");

  assert.throws(
    () =>
      movePngs(
        exportDir,
        dir,
        [
          ["a1.png", "screen-a.png"],
          ["b2.png", "screen-b.png"],
        ],
        { replace: true },
      ),
    { message: "the export is missing b2.png" },
  );

  assert.deepEqual(contents(dir), { "screen-a.png": "old a", "screen-b.png": "old b", "stale.png": "old stale" });
  assert.deepEqual(readdirSync(dir), ["screen-a.png", "screen-b.png", "stale.png"]);
});

// fails if: the target directory does not exist yet and the move does not create it
test("creates the target directory when it does not exist", (t) => {
  const { exportDir, dir } = scratch(t);
  writeFileSync(join(exportDir, "c3.png"), "new c");

  movePngs(exportDir, join(dir, "components"), [["c3.png", "card.png"]], { replace: true });

  assert.deepEqual(contents(join(dir, "components")), { "card.png": "new c" });
});

// fails if: the move renames across filesystems, which throws EXDEV (#216: a tmpfs TMPDIR and the repository's disk)
test("moves PNGs exported to a tmpfs into a directory on another filesystem", (t) => {
  const exportDir = mkdtempSync("/dev/shm/move-pngs-test-");
  const dir = mkdtempSync(join(dirname(fileURLToPath(import.meta.url)), "../.move-pngs-test-"));
  t.after(() => {
    rmSync(exportDir, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  });
  assert.notEqual(statSync(exportDir).dev, statSync(dir).dev, "/dev/shm must be a tmpfs apart from the repository");
  writeFileSync(join(exportDir, "a1.png"), "new a");
  writeFileSync(join(dir, "screen-a.png"), "old a");

  movePngs(exportDir, dir, [["a1.png", "screen-a.png"]], { replace: true });

  assert.deepEqual(contents(dir), { "screen-a.png": "new a" });
});
