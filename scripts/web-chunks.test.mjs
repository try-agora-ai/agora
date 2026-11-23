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
/**
 * The chunks the sign-in page's document loads first: the entry and what it imports statically, and, since #706, the
 * chunks it preloads with `modulepreload`, the screens outside Work and what they import (`build/app-html.ts`).
 */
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
    const byFile = new Map([...chunks].map(([key, chunk]) => [chunk.file, key]));
    const html = readFileSync(join(out, "index.html"), "utf8");
    const preloaded = [...html.matchAll(/<link rel="modulepreload"[^>]* href="\/([^"]+)"/g)].map(([, file]) => file);
    for (const file of preloaded) {
      const key = byFile.get(file);
      assert.ok(key, `index.html preloads ${file}, which the manifest does not name`);
      visit(key);
    }
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

const LIBRARY = /src\/components\/agora\/(agent-catalog|collection-list|connection-list|tool-list)\.tsx$/;
// #474: Manage's pages, drawn in Work's shell.
const MANAGE = /src\/screens\/(Members|ManageArea)\.tsx$/;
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

// fails if: an area is not a chunk of its own, so opening one downloads another; or Manage leaves Work's chunk, so going
// to Manage from Work waits for a chunk (#474: Manage is drawn in Work's shell)
test("the Library, Work with the Room and Manage, and the Markdown parser are each in chunks of their own", () => {
  const [library, manage, room, markdown] = [LIBRARY, MANAGE, ROOM, MARKDOWN].map(lazyChunksWith);
  assert.deepEqual(
    [library, room, markdown].map((keys) => keys.length > 0),
    [true, true, true],
  );
  assert.deepEqual(manage, room);
  const areas = [...library, ...room, ...markdown];
  assert.equal(new Set(areas).size, areas.length);
});

// fails if: a chunk is over the 500 kB past which Vite warns, or over the ceiling of its own (ADR-0074, #1215: only the
// livekit-client chunk, and only while the first load leaves it out)
test("no chunk is over 500 kB minified, or over its own ceiling when loaded on demand", () => {
  const { onDemandChunkBytes } = JSON.parse(readFileSync(join(web, "bundle-budget.json"), "utf8"));
  assert.deepEqual(onDemandChunkBytes, { "livekit-client": 560_000 });
  const ceiling = ([key, chunk]) => (initial.has(key) ? 500_000 : (onDemandChunkBytes[chunk.name] ?? 500_000));
  assert.deepEqual(
    [...chunks].filter((each) => each[1].bytes > ceiling(each)).map(([, chunk]) => chunk.file),
    [],
  );
  const livekit = [...chunks].filter(([, chunk]) => chunk.name === "livekit-client");
  assert.equal(livekit.length, 1);
  assert.equal(initial.has(livekit[0][0]), false);
});
