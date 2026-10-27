import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { before, test } from "node:test";
import { fileURLToPath } from "node:url";

// #457: what each chunk of the web's production build is made of, read from its manifest and source maps.

const web = fileURLToPath(new URL("../apps/web/", import.meta.url));
const vite = join(web, "node_modules/.bin/vite");

/** The chunk of each entry of the manifest, with the modules its source map names and its size. */
let chunks;
/** The chunks the browser loads before any `import()`: the entry and what it imports statically. */
let initial;

before(() => {
  const out = mkdtempSync(join(tmpdir(), "web-chunks-test-"));
  try {
    // #455 makes the build production by itself; until then the root .env would make it a development one.
    const build = spawnSync(
      process.execPath,
      [vite, "build", "--outDir", out, "--emptyOutDir", "--manifest", "--sourcemap", "--logLevel", "error"],
      { cwd: web, encoding: "utf8", env: { ...process.env, NODE_ENV: "production" } },
    );
    assert.equal(build.status, 0, build.stderr);
    const manifest = JSON.parse(readFileSync(join(out, ".vite/manifest.json"), "utf8"));
    chunks = new Map(
      Object.entries(manifest)
        .filter(([, chunk]) => chunk.file.endsWith(".js"))
        .map(([key, chunk]) => [
          key,
          {
            ...chunk,
            bytes: statSync(join(out, chunk.file)).size,
            // The bundler's own runtime chunk has no source map, and no module of ours.
            modules: existsSync(join(out, `${chunk.file}.map`))
              ? JSON.parse(readFileSync(join(out, `${chunk.file}.map`), "utf8")).sources
              : [],
          },
        ]),
    );
    initial = new Set();
    const visit = (key) => {
      if (initial.has(key)) return;
      initial.add(key);
      for (const imported of chunks.get(key)?.imports ?? []) visit(imported);
    };
    visit("index.html");
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

const LIBRARY = /src\/components\/agora\/(agent-catalog|collection-list|connection-list|tool-list)\.tsx$/;
const MANAGE = /src\/screens\/(Members|ManageRuns|ManageAllRooms)\.tsx$/;
const ROOM = /src\/components\/agora\/room-view\.tsx$/;
const MARKDOWN = /node_modules\/.*(micromark|mdast-util-from-markdown)\//;

const initialModules = () => [...initial].flatMap((key) => chunks.get(key).modules);
const lazyChunksWith = (pattern) =>
  [...chunks.keys()].filter((key) => !initial.has(key) && chunks.get(key).modules.some((each) => pattern.test(each)));

// fails if: the page to sign in, accept an invite or create a workspace downloads the Room, Library, Manage or Markdown
test("the chunks loaded first hold neither the Room, the Library, Manage nor the Markdown parser", () => {
  const loaded = initialModules();
  assert.deepEqual(
    [LIBRARY, MANAGE, ROOM, MARKDOWN].map((pattern) => loaded.filter((each) => pattern.test(each))),
    [[], [], [], []],
  );
  assert.ok(loaded.some((each) => each.endsWith("src/screens/SignIn.tsx")));
});

// fails if: an area is not a chunk of its own, so opening one downloads another
test("the Library, Manage, Work with the Room, and the Markdown parser are each in chunks of their own", () => {
  const areas = [LIBRARY, MANAGE, ROOM, MARKDOWN].map(lazyChunksWith);
  assert.deepEqual(
    areas.map((keys) => keys.length > 0),
    [true, true, true, true],
  );
  assert.equal(new Set(areas.flat()).size, areas.flat().length);
});

// fails if: a chunk is over the 500 kB past which Vite warns
test("no chunk is over 500 kB minified", () => {
  assert.deepEqual(
    [...chunks.values()].filter((chunk) => chunk.bytes > 500_000).map((chunk) => chunk.file),
    [],
  );
});
