import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  declaredTokens,
  fontsourceFamilies,
  roleProblems,
  scaleLiteralProblems,
  tailwindTheme,
  tokenProblems,
  typeLiteralProblems,
  webSources,
} from "./check-tokens.mjs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

const lib = {
  "color/primary": { type: "color", value: "#245cff" },
  "color/ring": { type: "color", value: "#245cff" },
  "color/ring-50": { type: "color", value: "#245cff80" },
  "radius/sm": { type: "number", value: 7.2 },
  "radius/lg": { type: "number", value: 12 },
  "radius/full": { type: "number", value: 9999 },
  "radius/composer": { type: "number", value: 18 },
  "spacing/4": { type: "number", value: 16 },
  "font/sans": { type: "string", value: "Figtree" },
  "font/serif": { type: "string", value: "Instrument Serif" },
};

// The families each @fontsource import of the fixture declares in its @font-face rules.
const families = (specifier) =>
  ({
    "@fontsource-variable/figtree": ["Figtree Variable"],
    "@fontsource/instrument-serif/400.css": ["Instrument Serif"],
  })[specifier] ?? [];

const css = `@import "tailwindcss";
@import "@fontsource-variable/figtree";
@import "@fontsource/instrument-serif/400.css";

@theme inline {
  --font-sans: "Figtree Variable", sans-serif;
  --font-serif: "Instrument Serif", serif;
  --color-primary: var(--primary);
  --radius-sm: calc(var(--radius) * 0.6);
  --radius-lg: var(--radius);
  --radius-3xl: calc(var(--radius) * 2.2);
}

:root {
  --primary: #245cff;
  --ring: #245CFF;
  --radius: 0.75rem;
  --composer-radius: 18px;
}

@layer base {
  html {
    @apply font-sans;
  }
}
`;

test("the library and index.css of the repository agree", () => {
  const library = JSON.parse(read("design/spike-pen/agora.lib.pen"));
  assert.deepEqual(
    tokenProblems(
      library.variables,
      read("apps/web/src/index.css"),
      fontsourceFamilies,
      tailwindTheme(),
      library.themes,
    ),
    [],
  );
});

// fails if: a third mode declared in the real library is ignored because the check only reads variable values.
test("the library cannot declare a third theme mode", () => {
  const library = structuredClone(JSON.parse(read("design/spike-pen/agora.lib.pen")));
  library.themes.mode.push("Sepia");
  assert.deepEqual(
    tokenProblems(
      library.variables,
      read("apps/web/src/index.css"),
      fontsourceFamilies,
      tailwindTheme(),
      library.themes,
    ),
    ["The library declares mode Sepia; only Light and Dark are allowed (ADR-0095)."],
  );
});

// fails if: the CLI stops passing the library's declared modes to the token check.
test("the CLI accepts the real two-mode library and refuses a third declared mode", () => {
  const root = mkdtempSync(join(tmpdir(), "agora-token-modes-"));
  try {
    mkdirSync(join(root, "scripts"));
    mkdirSync(join(root, "design/spike-pen"), { recursive: true });
    symlinkSync(fileURLToPath(new URL("../apps", import.meta.url)), join(root, "apps"));
    const checker = join(root, "scripts/check-tokens.mjs");
    writeFileSync(checker, readFileSync(new URL("./check-tokens.mjs", import.meta.url)));
    const library = structuredClone(JSON.parse(read("design/spike-pen/agora.lib.pen")));
    const libraryPath = join(root, "design/spike-pen/agora.lib.pen");
    writeFileSync(libraryPath, JSON.stringify(library));
    const baseline = spawnSync(process.execPath, [checker], { cwd: root, encoding: "utf8" });
    assert.equal(baseline.status, 0, baseline.stderr);
    library.themes.mode.push("Sepia");
    writeFileSync(libraryPath, JSON.stringify(library));
    const rejected = spawnSync(process.execPath, [checker], { cwd: root, encoding: "utf8" });
    assert.equal(rejected.status, 1, rejected.stderr);
    assert.match(rejected.stderr, /The library declares mode Sepia; only Light and Dark are allowed \(ADR-0095\)\./);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

for (const [name, extra, expected] of [
  [
    "color/primary",
    { theme: { mode: "Sepia" }, value: "#ff0000" },
    'color/primary has a value outside Light/Dark: {"mode":"Sepia"} (ADR-0095).',
  ],
  [
    "color/ring-50",
    { theme: { mode: "Sepia" }, value: "#ff000080" },
    'color/ring-50 has a value outside Light/Dark: {"mode":"Sepia"} (ADR-0095).',
  ],
  ["color/primary", { value: "#ff0000" }, "color/primary has a value outside Light/Dark: {} (ADR-0095)."],
  [
    "color/primary",
    { theme: { mode: "Light", contrast: "High" }, value: "#ff0000" },
    'color/primary has a value outside Light/Dark: {"mode":"Light","contrast":"High"} (ADR-0095).',
  ],
  [
    "color/primary",
    { theme: { mode: "Light" }, value: "#ff0000" },
    "color/primary declares Light more than once; each mode must have one color value (ADR-0095).",
  ],
]) {
  // fails if: find() ignores an extra color value, including a derived opacity or a value without a supported mode.
  test(`${name} rejects a value with ${JSON.stringify(extra.theme ?? {})}`, () => {
    const library = structuredClone(JSON.parse(read("design/spike-pen/agora.lib.pen")));
    library.variables[name].value.push(extra);
    assert.deepEqual(
      tokenProblems(
        library.variables,
        read("apps/web/src/index.css"),
        fontsourceFamilies,
        tailwindTheme(),
        library.themes,
      ),
      [expected],
    );
  });
}

test("the same values on both sides pass, whatever the case of the hex", () => {
  assert.deepEqual(tokenProblems(lib, css, families), []);
});

// fails if: the dark palette is refused or its values bypass the same parity checks as Light.
test("both declared theme palettes agree with their library modes", () => {
  const modes = {
    ...lib,
    "color/primary": {
      type: "color",
      value: [
        { theme: { mode: "Light" }, value: "#245cff" },
        { theme: { mode: "Dark" }, value: "#8ca9ff" },
      ],
    },
    "color/ring": {
      type: "color",
      value: [
        { theme: { mode: "Light" }, value: "#245cff" },
        { theme: { mode: "Dark" }, value: "#8ca9ff" },
      ],
    },
    "color/ring-50": {
      type: "color",
      value: [
        { theme: { mode: "Light" }, value: "#245cff80" },
        { theme: { mode: "Dark" }, value: "#8ca9ff80" },
      ],
    },
  };
  const themed = `${css}\n[data-theme="dark"] { --primary: #8ca9ff; --ring: #8ca9ff; }`;
  assert.deepEqual(tokenProblems(modes, themed, families), []);
  assert.deepEqual(tokenProblems(modes, themed.replace("--primary: #8ca9ff", "--primary: #000000"), families), [
    "--primary in [data-theme=dark] is #000000; the library has color/primary [Dark] = #8ca9ff.",
  ]);
  assert.deepEqual(tokenProblems(modes, themed.replace("--ring: #8ca9ff;", ""), families), [
    "color/ring [Dark] in the library has no --ring in [data-theme=dark]; add --ring: #8ca9ff.",
  ]);
  assert.deepEqual(
    tokenProblems(modes, themed.replace("--ring: #8ca9ff;", "--ring: #8ca9ff; --radius: 2rem;"), families),
    ["--radius in [data-theme=dark] overrides a shared shape token; keep it in :root (ADR-0095)."],
  );
  assert.deepEqual(tokenProblems(modes, `${themed}\n.other { --primary: #ffffff; }`, families), [
    "index.css must declare exactly one :root (Light) and one [data-theme=dark] (Dark) palette; other blocks may only reference declared tokens (ADR-0095).",
  ]);
  assert.deepEqual(tokenProblems(modes, css, families), [
    "index.css must declare exactly one :root (Light) and one [data-theme=dark] (Dark) palette; other blocks may only reference declared tokens (ADR-0095).",
  ]);
});

// fails if: a color changed on one side only slips by
test("a color with another value in index.css is reported with the library value", () => {
  assert.deepEqual(tokenProblems(lib, css.replace("--primary: #245cff", "--primary: #1d4bd1"), families), [
    "--primary in index.css is #1d4bd1; the library has color/primary = #245cff.",
  ]);
});

// fails if: a token added to the CSS by hand, or to the library without the CSS, goes unnoticed
test("a token on one side only is reported", () => {
  assert.deepEqual(
    tokenProblems(lib, css.replace("--ring: #245CFF;", "--ring: #245CFF;\n  --brand: #000000;"), families),
    ["--brand in index.css has no variable in the library (color/brand)."],
  );
  assert.deepEqual(tokenProblems({ ...lib, "color/muted": { type: "color", value: "#f7f7f4" } }, css, families), [
    "color/muted in the library has no --muted in the :root of index.css; add --muted: #f7f7f4.",
  ]);
});

// fails if: a derived opacity variable drifts from its token
test("a derived opacity variable must be its token with the alpha in the hex", () => {
  assert.deepEqual(tokenProblems({ ...lib, "color/ring-50": { type: "color", value: "#245cff40" } }, css, families), [
    "color/ring-50 in the library is #245cff40; as ring at 50 % it must be #245cff80.",
  ]);
});

// fails if: the radius, its multipliers or the composer radius drift
test("radii are compared in pixels, through --radius and the multipliers of @theme", () => {
  assert.deepEqual(tokenProblems(lib, css.replace("--radius: 0.75rem", "--radius: 0.5rem"), families), [
    "--radius in index.css is 8 px; the library has radius/lg = 12.",
    "--radius-sm in index.css is 4.8 px; the library has radius/sm = 7.2.",
  ]);
  assert.deepEqual(tokenProblems(lib, css.replace("* 0.6", "* 0.5"), families), [
    "--radius-sm in index.css is 6 px; the library has radius/sm = 7.2.",
  ]);
  assert.deepEqual(tokenProblems(lib, css.replace("--composer-radius: 18px", "--composer-radius: 16px"), families), [
    "--composer-radius in index.css is 16 px; the library has radius/composer = 18.",
  ]);
  assert.deepEqual(tokenProblems({ ...lib, "radius/xl": { type: "number", value: 16.8 } }, css, families), [
    "radius/xl in the library has no --radius-xl in the @theme of index.css.",
  ]);
});

// fails if: a size written as var(--radius) is taken as right whatever --radius is
test("a size that is --radius itself is compared with the value of --radius", () => {
  assert.deepEqual(tokenProblems(lib, css.replace("calc(var(--radius) * 0.6)", "var(--radius)"), families), [
    "--radius-sm in index.css is 12 px; the library has radius/sm = 7.2.",
  ]);
});

// fails if: a unit other than px or rem (18em) is read as pixels
test("a radius in a unit other than px or rem is refused", () => {
  assert.deepEqual(tokenProblems(lib, css.replace("--composer-radius: 18px", "--composer-radius: 18em"), families), [
    "--composer-radius in index.css is 18em; write it in px or rem, the units the check compares.",
  ]);
  assert.deepEqual(tokenProblems(lib, css.replace("--radius: 0.75rem", "--radius: 0.75em"), families), [
    "--radius in index.css is 0.75em; write it in px or rem, the units the check compares.",
  ]);
});

// fails if: the CSS names a family the imported @fontsource package does not serve, and the browser falls back
test("the font family of the CSS is one the imported @fontsource package declares", () => {
  assert.deepEqual(tokenProblems(lib, css.replace('"Figtree Variable"', '"Figtree"'), families), [
    'font/sans in the library is "Figtree"; --font-sans in index.css starts with "Figtree", which @fontsource-variable/figtree does not declare ("Figtree Variable").',
  ]);
});

// fails if: the families are not read from the installed package, so the check trusts a list written by hand
test("the families are read from the @font-face rules of the installed package", () => {
  assert.deepEqual(fontsourceFamilies("@fontsource-variable/figtree"), ["Figtree Variable"]);
  assert.deepEqual(fontsourceFamilies("@fontsource/instrument-serif/400.css"), ["Instrument Serif"]);
});

// fails if: the web shows a font other than the one the screens are drawn with, or does not serve it
test("each font of the library is the font of the CSS and is served by a @fontsource import", () => {
  assert.deepEqual(tokenProblems(lib, css.replace('"Figtree Variable"', '"Inter"'), families), [
    'font/sans in the library is "Figtree"; --font-sans in index.css starts with "Inter".',
  ]);
  assert.deepEqual(tokenProblems(lib, css.replace('@import "@fontsource/instrument-serif/400.css";\n', ""), families), [
    'font/serif in the library is "Instrument Serif", and index.css imports no @fontsource package for it (@fontsource/instrument-serif).',
  ]);
});

// fails if: a second set of values (the shadcn default, a dark mode) hides behind the one the check reads
test("index.css declares the values in a single :root block", () => {
  assert.deepEqual(
    tokenProblems(lib, `${css}\n.dark {\n  --primary: #ffffff;\n}\n:root {\n  --primary: #000000;\n}\n`, families),
    [
      "index.css declares tokens in `.dark`, `:root`; keep a single :root block, the library has only the Light mode (docs/DESIGN.md).",
    ],
  );
});

// fails if: a surface in another palette (#716) is refused when it only points tokens at others of :root, or passes
// with a value of its own or a token :root does not declare
test("a block outside :root may only point tokens at others of :root", () => {
  const surface = (body) => `${css}\n[data-surface="floating"] {\n${body}\n}\n`;
  assert.deepEqual(
    tokenProblems(
      lib,
      surface("  --primary: var(--ring);\n  --ring: oklch(from var(--primary) calc(l + 0.2) c h);"),
      families,
    ),
    [],
  );
  assert.deepEqual(tokenProblems(lib, surface("  --primary: #ffffff;"), families), [
    'index.css declares tokens in `[data-surface="floating"]`; keep a single :root block, the library has only the Light mode (docs/DESIGN.md).',
  ]);
  assert.deepEqual(tokenProblems(lib, surface("  --primary: var(--sidebar);"), families), [
    'index.css declares tokens in `[data-surface="floating"]`; keep a single :root block, the library has only the Light mode (docs/DESIGN.md).',
  ]);
});

test("bun run verify runs the token check", () => {
  const { scripts } = JSON.parse(read("package.json"));
  assert.equal(scripts["check:tokens"], "node scripts/check-tokens.mjs");
  assert.match(scripts.verify, /node scripts\/verify\.mjs$/);
  assert.match(read("scripts/verify.mjs"), /"check:tokens"/);
});

// fails if: the generator goes back to reading the values from the CSS, making the CSS the source again (ADR-0028)
test("build-lib.mjs writes the values of the tokens instead of reading them from the CSS", () => {
  assert.doesNotMatch(read("design/spike-pen/build-lib.mjs"), /readFileSync\([^)]*index\.css/);
});

// The type scale of the fixture: sizes and line heights the CSS declares, and ones it takes from Tailwind's theme.
const typeLib = {
  "text/13": { type: "number", value: 13 },
  "text/xs": { type: "number", value: 12 },
  "leading/display": { type: "number", value: 1.1 },
  "leading/normal": { type: "number", value: 1.5 },
};
const tailwind = { "text-xs": "0.75rem", "text-xs--line-height": "calc(1 / 0.75)", "leading-normal": "1.5" };
const typeCss = css.replace("  --radius-sm:", "  --text-13: 13px;\n  --leading-display: 1.1;\n  --radius-sm:");

test("the type scale of the library is the one of index.css and of the Tailwind theme", () => {
  assert.deepEqual(tokenProblems({ ...lib, ...typeLib }, typeCss, families, tailwind), []);
});

// fails if: a step moved out of @theme inline (#1310, so a role can move it) is no longer compared, or its block is
// taken for a palette
test("a step in a plain @theme block is compared as one of @theme inline", () => {
  const split = typeCss
    .replace("  --text-13: 13px;\n", "")
    .replace("@theme inline {", "@theme {\n  --text-13: 13px;\n}\n\n@theme inline {");
  assert.deepEqual(tokenProblems({ ...lib, ...typeLib }, split, families, tailwind), []);
  assert.deepEqual(
    tokenProblems({ ...lib, ...typeLib }, split.replace("--text-13: 13px", "--text-13: 14px"), families, tailwind),
    ["--text-13 in index.css is 14 px; the library has text/13 = 13."],
  );
});

// fails if: a size or a line height changed on one side only slips by
test("a size or a line height with another value is reported with the library value", () => {
  assert.deepEqual(
    tokenProblems(
      { ...lib, ...typeLib },
      typeCss.replace("--text-13: 13px", "--text-13: 0.875rem"),
      families,
      tailwind,
    ),
    ["--text-13 in index.css is 14 px; the library has text/13 = 13."],
  );
  assert.deepEqual(
    tokenProblems(
      { ...lib, ...typeLib },
      typeCss.replace("--leading-display: 1.1", "--leading-display: 1.2"),
      families,
      tailwind,
    ),
    ["--leading-display in index.css is 1.2; the library has leading/display = 1.1."],
  );
  assert.deepEqual(tokenProblems({ ...lib, ...typeLib }, typeCss, families, { ...tailwind, "text-xs": "0.8rem" }), [
    "--text-xs of the Tailwind theme is 12.8 px; the library has text/xs = 12.",
  ]);
});

// fails if: a step of the scale exists on one side only
test("a size or a line height on one side only is reported", () => {
  assert.deepEqual(
    tokenProblems({ ...lib, ...typeLib, "text/26": { type: "number", value: 26 } }, typeCss, families, tailwind),
    [
      "text/26 in the library has no --text-26 in the @theme of index.css nor in the Tailwind theme; add --text-26: 26px.",
    ],
  );
  assert.deepEqual(
    tokenProblems(
      { ...lib, ...typeLib },
      typeCss.replace("--text-13: 13px;", "--text-13: 13px;\n  --text-hero: 60px;\n  --text-hero--line-height: 1;"),
      families,
      tailwind,
    ),
    ["--text-hero in index.css has no variable in the library (text/hero)."],
  );
  assert.deepEqual(
    tokenProblems(
      { ...lib, ...typeLib },
      typeCss.replace("--leading-display: 1.1;", "--leading-display: 1.1;\n  --leading-tagline: 1.45;"),
      families,
      tailwind,
    ),
    ["--leading-tagline in index.css has no variable in the library (leading/tagline)."],
  );
});

// fails if: a line height in px is read as a ratio, or a size in another unit as pixels
test("line heights are ratios and sizes are px or rem", () => {
  assert.deepEqual(
    tokenProblems(
      { ...lib, ...typeLib },
      typeCss.replace("--leading-display: 1.1", "--leading-display: 17px"),
      families,
      tailwind,
    ),
    ["--leading-display in index.css is 17px; write it as a ratio of the font size, as the lineHeight of the library."],
  );
  assert.deepEqual(
    tokenProblems({ ...lib, ...typeLib }, typeCss.replace("--text-13: 13px", "--text-13: 13pt"), families, tailwind),
    ["--text-13 in index.css is 13pt; write it in px or rem, the units the check compares."],
  );
});

// fails if: a role of the scale (#1310) is taken for a third palette, or lets in a size, a line height or a spacing
// unit that is not the scale's
test("a role of the scale moves steps to other steps of the library, with their line height", () => {
  const roleLib = { ...lib, ...typeLib, "text/sm": { type: "number", value: 14 } };
  const roleTailwind = { ...tailwind, "text-sm": "0.875rem", "text-sm--line-height": "calc(1.25 / 0.875)" };
  const role = (body) => `${typeCss}\n:is([data-scale="interface"], [data-slot="sidebar"]) {\n${body}\n}\n`;
  const valid = "  --spacing: 4.5px;\n  --text-xs: 13px;\n  --text-xs--line-height: initial;\n  --text-13: 14px;";
  assert.deepEqual(tokenProblems(roleLib, role(valid), families, roleTailwind), []);
  assert.deepEqual(tokenProblems(roleLib, role(valid.replace("initial", "calc(1 / 0.75)")), families, roleTailwind), [
    '--text-xs--line-height in :is([data-scale="interface"], [data-slot="sidebar"]) is calc(1 / 0.75); text-xs moved to text/13 takes initial.',
  ]);
  const where = "[data-scale=interface]";
  // A step whose class sets a line height keeps the old ratio unless the role moves its pair.
  assert.deepEqual(roleProblems(where, { "text-xs": "14px" }, roleLib, roleTailwind), [
    "--text-xs--line-height in [data-scale=interface] is missing; text-xs moved to text/sm takes calc(1.25 / 0.875).",
  ]);
  assert.deepEqual(
    roleProblems(where, { "text-xs": "14px", "text-xs--line-height": "calc(1.25 / 0.875)" }, roleLib, roleTailwind),
    [],
  );
  assert.deepEqual(roleProblems(where, { "text-13": "15px" }, roleLib, roleTailwind), [
    '--text-13 in [data-scale=interface] is 15px, not a step of the library\'s type scale (docs/DESIGN.md, "Escala tipográfica").',
  ]);
  assert.deepEqual(roleProblems(where, { "text-hero": "14px" }, roleLib, roleTailwind), [
    "--text-hero in [data-scale=interface] moves text/hero, which is not a step of the library's type scale.",
  ]);
  assert.deepEqual(roleProblems(where, { "text-13": "14px", "text-13--line-height": "1.2" }, roleLib, roleTailwind), [
    "--text-13--line-height in [data-scale=interface] is a line height text-13 does not read; leave it out.",
  ]);
  assert.deepEqual(roleProblems(where, { "text-xs--line-height": "calc(1.25 / 0.875)" }, roleLib, roleTailwind), [
    "--text-xs--line-height in [data-scale=interface] gives a line height to a step it does not move; move --text-xs too.",
  ]);
  assert.deepEqual(roleProblems(where, { spacing: "1.1" }, roleLib, roleTailwind), [
    "--spacing in [data-scale=interface] is 1.1; write the spacing unit in px or rem.",
  ]);
});

// fails if: a literal size or line height comes back to a component of the web
test("a literal text size or line height in the web is reported where it is", () => {
  const source = [
    'export const A = () => <p className="text-[13px] leading-5">a</p>;',
    'export const B = () => <p className="md:text-[length:0.8rem] leading-[18px]">b</p>;',
    'export const C = () => <p className="leading-[1.1] text-[#fff] text-[color:var(--x)] rounded-[10px]">c</p>;',
  ].join("\n");
  const fix =
    'use a step of the type scale, a var() of a token declared in apps/web/src/index.css, or a color with the color: hint (docs/DESIGN.md, "Escala tipográfica").';
  assert.deepEqual(typeLiteralProblems([{ path: "apps/web/src/components/agora/planted.tsx", source }], new Set()), [
    `apps/web/src/components/agora/planted.tsx:1: text-[13px] is an arbitrary text value; ${fix}`,
    `apps/web/src/components/agora/planted.tsx:2: text-[length:0.8rem] is an arbitrary text value; ${fix}`,
    `apps/web/src/components/agora/planted.tsx:2: leading-[18px] is an arbitrary line height; ${fix}`,
    `apps/web/src/components/agora/planted.tsx:3: leading-[1.1] is an arbitrary line height; ${fix}`,
    `apps/web/src/components/agora/planted.tsx:3: text-[#fff] is an arbitrary text value; ${fix}`,
  ]);
});

// fails if: an arbitrary size that is not a plain number (a CSS function, an undeclared variable) passes the check
test("any arbitrary text or line height value is reported, except a declared token or a color", () => {
  const declared = declaredTokens(
    ":root { --primary: #245cff; }\n@theme inline { --text-13: 13px; --leading-display: 1.1; }",
  );
  const source = [
    'export const A = () => <p className="text-[calc(13px)] text-[clamp(13px,1vw,16px)]">a</p>;',
    'export const B = () => <p className="leading-[calc(1em+2px)] text-[length:min(13px,2vw)] text-sm/[18px]">b</p>;',
    'export const C = () => <p className="text-[var(--text-14)] text-(--text-14) text-[#fff]">c</p>;',
    'export const D = () => <p className="text-[var(--text-13)] text-(--text-13) text-[length:var(--text-13)]">d</p>;',
    'export const E = () => <p className="leading-[var(--leading-display)] text-[color:var(--x)] text-[var(--primary)]">e</p>;',
  ].join("\n");
  const fix =
    'use a step of the type scale, a var() of a token declared in apps/web/src/index.css, or a color with the color: hint (docs/DESIGN.md, "Escala tipográfica").';
  assert.deepEqual(typeLiteralProblems([{ path: "apps/web/src/components/agora/planted.tsx", source }], declared), [
    `apps/web/src/components/agora/planted.tsx:1: text-[calc(13px)] is an arbitrary text value; ${fix}`,
    `apps/web/src/components/agora/planted.tsx:1: text-[clamp(13px,1vw,16px)] is an arbitrary text value; ${fix}`,
    `apps/web/src/components/agora/planted.tsx:2: leading-[calc(1em+2px)] is an arbitrary line height; ${fix}`,
    `apps/web/src/components/agora/planted.tsx:2: text-[length:min(13px,2vw)] is an arbitrary text value; ${fix}`,
    `apps/web/src/components/agora/planted.tsx:2: text-sm/[18px] is an arbitrary line height; ${fix}`,
    `apps/web/src/components/agora/planted.tsx:3: text-[var(--text-14)] is an arbitrary text value; ${fix}`,
    `apps/web/src/components/agora/planted.tsx:3: text-(--text-14) is an arbitrary text value; ${fix}`,
    `apps/web/src/components/agora/planted.tsx:3: text-[#fff] is an arbitrary text value; ${fix}`,
  ]);
});

// fails if: the components of the repository keep a literal, or the check reads the shadcn code it must not edit
test("the web has no literal text size or line height outside components/ui", () => {
  const sources = webSources();
  assert.ok(sources.some((s) => s.path === "apps/web/src/components/agora/message-bubble.tsx"));
  assert.ok(sources.some((s) => s.path === "apps/web/src/screens/SignIn.tsx"));
  assert.deepEqual(
    sources.filter((s) => s.path.startsWith("apps/web/src/components/ui/")),
    [],
  );
  assert.deepEqual(typeLiteralProblems(sources, declaredTokens(read("apps/web/src/index.css"))), []);
});

// #481: measures, radii, shadows and text sizes come from the scale or a token.

const planted = (...lines) => [{ path: "apps/web/src/components/agora/planted.tsx", source: lines.join("\n") }];
const LENGTH =
  'use a step of the spacing scale, --spacing(n) or a var() of a token declared in apps/web/src/index.css (docs/DESIGN.md, "Medidas, raios e sombras").';
const SHADOW = 'use a --shadow-* token of apps/web/src/index.css (docs/DESIGN.md, "Medidas, raios e sombras").';
const STEP = 'use a step of the type scale (docs/DESIGN.md, "Escala tipográfica").';
const steps = new Set(["xs", "sm", "base", "lg", "5xl"]);

// fails if: a length written in px, rem or em in an arbitrary value of a component of ours passes the check
test("a length in an arbitrary value is reported where it is, whatever the utility", () => {
  const found = scaleLiteralProblems(
    planted(
      'export const A = () => <p className="w-[420px] rounded-[10px] size-[18px]">a</p>;',
      'export const B = () => <p className="max-h-[calc(100dvh-5rem)] hover:p-[3px] -mt-[0.5em] grid-cols-[140px_1fr]">b</p>;',
    ),
    steps,
  );
  assert.deepEqual(found, [
    `apps/web/src/components/agora/planted.tsx:1: w-[420px] is a length outside the scale; ${LENGTH}`,
    `apps/web/src/components/agora/planted.tsx:1: rounded-[10px] is a length outside the scale; ${LENGTH}`,
    `apps/web/src/components/agora/planted.tsx:1: size-[18px] is a length outside the scale; ${LENGTH}`,
    `apps/web/src/components/agora/planted.tsx:2: max-h-[calc(100dvh-5rem)] is a length outside the scale; ${LENGTH}`,
    `apps/web/src/components/agora/planted.tsx:2: p-[3px] is a length outside the scale; ${LENGTH}`,
    `apps/web/src/components/agora/planted.tsx:2: mt-[0.5em] is a length outside the scale; ${LENGTH}`,
    `apps/web/src/components/agora/planted.tsx:2: grid-cols-[140px_1fr] is a length outside the scale; ${LENGTH}`,
  ]);
});

// fails if: any arbitrary shadow, even one built of tokens, passes: a shadow is a token
test("every arbitrary shadow is reported", () => {
  assert.deepEqual(
    scaleLiteralProblems(
      planted(
        'const a = "shadow-[0_6px_24px_rgb(0_0_0/0.08)] shadow-(--x) shadow-[var(--shadow-dialog)] shadow-dialog";',
      ),
      steps,
    ),
    [
      `apps/web/src/components/agora/planted.tsx:1: shadow-[0_6px_24px_rgb(0_0_0/0.08)] is an arbitrary shadow; ${SHADOW}`,
      `apps/web/src/components/agora/planted.tsx:1: shadow-(--x) is an arbitrary shadow; ${SHADOW}`,
      `apps/web/src/components/agora/planted.tsx:1: shadow-[var(--shadow-dialog)] is an arbitrary shadow; ${SHADOW}`,
    ],
  );
});

// fails if: a size of Tailwind's that the type scale does not list passes, or one it lists is reported
test("a text size of Tailwind's outside the type scale is reported", () => {
  assert.deepEqual(
    scaleLiteralProblems(
      planted(
        'const a = "text-2xl text-lg md:text-xl text-sm/6 text-base text-5xl text-3xl text-xs";',
        'const b = "text-13 text-foreground text-muted-foreground text-left text-xl-ish";',
      ),
      steps,
    ),
    [
      `apps/web/src/components/agora/planted.tsx:1: text-2xl is a text size outside the type scale; ${STEP}`,
      `apps/web/src/components/agora/planted.tsx:1: text-xl is a text size outside the type scale; ${STEP}`,
      `apps/web/src/components/agora/planted.tsx:1: text-3xl is a text size outside the type scale; ${STEP}`,
    ],
  );
});

// fails if: a composition of the scale and of tokens, a variant's own bracket, or a value without a length is reported
test("compositions of the scale and tokens, variants and values without a length pass", () => {
  assert.deepEqual(
    scaleLiteralProblems(
      planted(
        'const a = "grid-cols-[minmax(0,1fr)_--spacing(60)] max-w-[min(--spacing(135),80%)] w-[30%] h-[min(85vh,--spacing(190))]";',
        'const b = "rounded-[var(--composer-radius)] bg-[oklch(from_var(--sidebar)_calc(l+0.06)_c_h)] transition-[filter]";',
        'const c = "@min-[720px]:grid-cols-[auto_minmax(0,1fr)_auto] data-[state=open]:bg-muted has-[>svg]:px-2 min-[480px]:w-full";',
        'const d = "text-[13px] leading-[18px] w-px h-px";',
      ),
      steps,
    ),
    [],
  );
});

// fails if: the one exception docs/DESIGN.md allows passes elsewhere, or is reported where it is allowed
test("the corner of the Google sign-in button is allowed on the sign-in page only", () => {
  const line = 'const corner = "rounded-[4px]";';
  assert.deepEqual(scaleLiteralProblems([{ path: "apps/web/src/screens/SignIn.tsx", source: line }], steps), []);
  assert.deepEqual(scaleLiteralProblems(planted(line), steps), [
    `apps/web/src/components/agora/planted.tsx:1: rounded-[4px] is a length outside the scale; ${LENGTH}`,
  ]);
});

// fails if: the web keeps a length, a shadow or a text size outside the scale in a component of ours
test("the web has no length, shadow or text size outside the scale outside components/ui", () => {
  const steps = new Set(
    Object.keys(JSON.parse(read("design/spike-pen/agora.lib.pen")).variables)
      .filter((key) => key.startsWith("text/"))
      .map((key) => key.slice("text/".length)),
  );
  assert.deepEqual(scaleLiteralProblems(webSources(), steps), []);
});

// fails if: the brand loses its approved serif or other product text reintroduces it (#850, ADR-0093).
test("the serif family is reserved for the wordmark", () => {
  const sources = webSources();
  assert.match(sources.find(({ path }) => path.endsWith("/wordmark.tsx")).source, /\bfont-serif\b/);
  assert.deepEqual(
    sources
      .filter(({ path, source }) => !path.endsWith("/wordmark.tsx") && /\bfont-serif\b/.test(source))
      .map(({ path }) => path),
    [],
  );
});

// fails if: the approved interface family changes, or the browser imports do not serve the chosen family (#853).
test("the chosen interface font is Figtree and the brand keeps Instrument Serif", () => {
  const library = JSON.parse(read("design/spike-pen/agora.lib.pen")).variables;
  assert.equal(library["font/sans"].value, "Figtree");
  assert.equal(library["font/serif"].value, "Instrument Serif");
  assert.match(read("apps/web/src/index.css"), /@fontsource-variable\/figtree/);
  assert.doesNotMatch(read("apps/web/src/index.css"), /@fontsource-variable\/dm-sans/);
});
