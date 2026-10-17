import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fontsourceFamilies, tokenProblems } from "./check-tokens.mjs";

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
  "font/sans": { type: "string", value: "DM Sans" },
  "font/serif": { type: "string", value: "Instrument Serif" },
};

// The families each @fontsource import of the fixture declares in its @font-face rules.
const families = (specifier) =>
  ({
    "@fontsource-variable/dm-sans": ["DM Sans Variable"],
    "@fontsource/instrument-serif/400.css": ["Instrument Serif"],
  })[specifier] ?? [];

const css = `@import "tailwindcss";
@import "@fontsource-variable/dm-sans";
@import "@fontsource/instrument-serif/400.css";

@theme inline {
  --font-sans: "DM Sans Variable", sans-serif;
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
  const library = JSON.parse(read("design/spike-pen/agora.lib.pen")).variables;
  assert.deepEqual(tokenProblems(library, read("apps/web/src/index.css"), fontsourceFamilies), []);
});

test("the same values on both sides pass, whatever the case of the hex", () => {
  assert.deepEqual(tokenProblems(lib, css, families), []);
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
  assert.deepEqual(tokenProblems(lib, css.replace('"DM Sans Variable"', '"DM Sans"'), families), [
    'font/sans in the library is "DM Sans"; --font-sans in index.css starts with "DM Sans", which @fontsource-variable/dm-sans does not declare ("DM Sans Variable").',
  ]);
});

// fails if: the families are not read from the installed package, so the check trusts a list written by hand
test("the families are read from the @font-face rules of the installed package", () => {
  assert.deepEqual(fontsourceFamilies("@fontsource-variable/dm-sans"), ["DM Sans Variable"]);
  assert.deepEqual(fontsourceFamilies("@fontsource/instrument-serif/400.css"), ["Instrument Serif"]);
});

// fails if: the web shows a font other than the one the screens are drawn with, or does not serve it
test("each font of the library is the font of the CSS and is served by a @fontsource import", () => {
  assert.deepEqual(tokenProblems(lib, css.replace('"DM Sans Variable"', '"Inter"'), families), [
    'font/sans in the library is "DM Sans"; --font-sans in index.css starts with "Inter".',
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

test("bun run verify runs the token check", () => {
  const { scripts } = JSON.parse(read("package.json"));
  assert.equal(scripts["check:tokens"], "node scripts/check-tokens.mjs");
  assert.match(scripts.verify, / bun run check:tokens /);
});

// fails if: the generator goes back to reading the values from the CSS, making the CSS the source again (ADR-0028)
test("build-lib.mjs writes the values of the tokens instead of reading them from the CSS", () => {
  assert.doesNotMatch(read("design/spike-pen/build-lib.mjs"), /readFileSync\([^)]*index\.css/);
});
