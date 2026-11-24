// Checks that the tokens of the web (apps/web/src/index.css) are the variables of the pen.dev library
// (design/spike-pen/agora.lib.pen), the source of the design (ADR-0028). The values are written in
// design/spike-pen/build-lib.mjs; a change goes there first, then the generated library, then index.css.
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const declarations = (body) =>
  Object.fromEntries([...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));

// 1rem = 16px, as the generator has always converted --radius. Any other unit is not a pixel count: NaN.
const pixels = (value) => {
  const [, number, unit] = value.match(/^(\d*\.?\d+)(px|rem)$/) ?? [];
  return unit === undefined ? Number.NaN : Number(number) * (unit === "rem" ? 16 : 1);
};
const round = (value) => Math.round(value * 10) / 10;

const webRequire = createRequire(new URL("../apps/web/package.json", import.meta.url));

/** The families the @font-face rules of an @fontsource import of the web declare, as the browser will see them. */
export function fontsourceFamilies(specifier) {
  const path = webRequire.resolve(specifier.endsWith(".css") ? specifier : `${specifier}/index.css`);
  const faces = readFileSync(path, "utf8").matchAll(/font-family:\s*['"]([^'"]+)['"]/g);
  return [...new Set([...faces].map((m) => m[1]))];
}

/** The declarations of the Tailwind theme the web builds with, for the steps of the scale index.css does not redefine. */
export function tailwindTheme() {
  return declarations(readFileSync(webRequire.resolve("tailwindcss/theme.css"), "utf8"));
}

const web = new URL("../apps/web/src/", import.meta.url);

/** The TypeScript sources of the web, without components/ui: shadcn code, not edited by hand (apps/web/AGENTS.md). */
export function webSources() {
  return readdirSync(web, { recursive: true })
    .filter((file) => /\.tsx?$/.test(file) && !file.startsWith("components/ui/"))
    .sort()
    .map((file) => ({ path: `apps/web/src/${file}`, source: readFileSync(new URL(file, web), "utf8") }));
}

/** The names of the custom properties index.css declares, in :root and in @theme, without the leading dashes. */
export function declaredTokens(source) {
  return new Set(Object.keys(declarations(source.replace(/\/\*[\s\S]*?\*\//g, ""))));
}

// Every arbitrary value of text-* and leading-*: `text-[…]`, `text-(…)`, `leading-[…]`, `leading-(…)`, and the line
// height after the slash of a size (`text-sm/[18px]`).
const ARBITRARY = /\b(?:(text|leading)-(?:\[([^\]]*)\]|\(([^)]*)\))|text-[\w.-]+\/(?:\[([^\]]*)\]|\(([^)]*)\)))/g;

/**
 * #225: one message per arbitrary text or line height value. The rule is a refusal with two exceptions, not a list of
 * the shapes a literal takes: `calc(13px)` and `clamp(…)` are sizes as much as `13px` is. Allowed are a var() of a
 * token index.css declares (`text-[var(--text-13)]`, `text-(--text-13)`) and a color with Tailwind's `color:` hint.
 */
export function typeLiteralProblems(sources, declared) {
  const allowed = (group, value, shorthand) => {
    if (group === "text" && value.startsWith("color:")) return true;
    const unhinted = value.replace(/^(?:length|number):/, "");
    const name = unhinted.match(shorthand ? /^--([\w-]+)$/ : /^var\(--([\w-]+)\)$/)?.[1];
    return name !== undefined && declared.has(name);
  };
  return sources.flatMap(({ path, source }) =>
    source
      .split("\n")
      .flatMap((line, index) =>
        [...line.matchAll(ARBITRARY)]
          .filter(([, group, bracket, paren, slashBracket, slashParen]) =>
            group
              ? !allowed(group, bracket ?? paren, paren !== undefined)
              : !allowed("leading", slashBracket ?? slashParen, slashParen !== undefined),
          )
          .map(
            ([literal, group]) =>
              `${path}:${index + 1}: ${literal} is an arbitrary ${group === "text" ? "text value" : "line height"}; use a step of the type scale, a var() of a token declared in apps/web/src/index.css, or a color with the color: hint (docs/DESIGN.md, "Escala tipográfica").`,
          ),
      ),
  );
}

// #481: an arbitrary value of a utility, `x-[…]` or `x-(…)`, not a variant's (`data-[state=open]:`, `@min-[720px]:`),
// which is followed by a colon. Text and line heights are typeLiteralProblems'.
const ARBITRARY_VALUE = /(?<![\w-])-?((?:[a-z][\w]*)(?:-[a-z][\w]*)*)-(\[[^\]\s]*\]|\([^)\s]*\))(?![\w:])/g;
// A length written as a number: 420px, 2.5rem, .5em. A step of the scale is --spacing(n), a token is var(--x).
// Underscores are spaces in Tailwind's arbitrary values (`140px_1fr`), and a minus is calc's (`100dvh-5rem`).
const LENGTH = /(?<![a-zA-Z0-9.])\d*\.?\d+(?:px|rem|em)(?![a-zA-Z0-9-])/;
// Tailwind's sizes of text; a step of the scale is one the library lists (text/<step>).
const TEXT_SIZE = /(?<![\w-])text-(xs|sm|base|lg|xl|[2-9]xl)(?![\w-])/g;
/**
 * docs/DESIGN.md, "Medidas, raios e sombras": the lengths allowed with their reason. The Google button is the brand's
 * own asset, with a 4 px corner its focus ring follows.
 */
const ALLOWED_LENGTHS = [{ path: "apps/web/src/screens/SignIn.tsx", literal: "rounded-[4px]" }];

/**
 * #481: one message per length, shadow or text size outside the scale in a component of ours. A length in px, rem or
 * em inside an arbitrary value is refused, since the scale gives it (`w-105`, `--spacing(35)`) or a token does; every
 * arbitrary shadow is refused, since a shadow is a token (`shadow-dialog`); a text size of Tailwind's passes only if the
 * type scale lists it.
 */
export function scaleLiteralProblems(sources, textSteps) {
  const where = (path, index) => `${path}:${index + 1}`;
  return sources.flatMap(({ path, source }) =>
    source.split("\n").flatMap((line, index) => {
      const problems = [];
      for (const [literal, utility, value] of line.matchAll(ARBITRARY_VALUE)) {
        const plain = literal.replace(/^-/, "");
        if (utility === "text" || utility === "leading") continue;
        if (utility === "shadow") {
          problems.push(
            `${where(path, index)}: ${plain} is an arbitrary shadow; use a --shadow-* token of apps/web/src/index.css (docs/DESIGN.md, "Medidas, raios e sombras").`,
          );
        } else if (
          LENGTH.test(value) &&
          !ALLOWED_LENGTHS.some((allowed) => allowed.path === path && allowed.literal === plain)
        ) {
          problems.push(
            `${where(path, index)}: ${plain} is a length outside the scale; use a step of the spacing scale, --spacing(n) or a var() of a token declared in apps/web/src/index.css (docs/DESIGN.md, "Medidas, raios e sombras").`,
          );
        }
      }
      for (const [literal, step] of line.matchAll(TEXT_SIZE)) {
        if (!textSteps.has(step)) {
          problems.push(
            `${where(path, index)}: ${literal} is a text size outside the type scale; use a step of the type scale (docs/DESIGN.md, "Escala tipográfica").`,
          );
        }
      }
      return problems;
    }),
  );
}

// #1310: what a role of the scale may declare: the spacing unit, a type step and its line height.
const ROLE_TOKEN = /^(?:spacing|text-[\w]+(?:--line-height)?)$/;

/**
 * #1310: one message per value of a role of the scale that is not the scale's. A step becomes another step of the
 * library, with the line height Tailwind gives that step; the spacing unit is a length in px or rem. So a role moves
 * the scale without adding a size of its own.
 */
export function roleProblems(selector, values, variables, tailwind = {}) {
  const steps = Object.entries(variables)
    .filter(([key]) => key.startsWith("text/"))
    .map(([key, { value }]) => ({ step: key.slice("text/".length), value }));
  const problems = [];
  for (const [name, value] of Object.entries(values)) {
    if (name === "spacing") {
      if (Number.isNaN(pixels(value)))
        problems.push(`--spacing in ${selector} is ${value}; write the spacing unit in px or rem.`);
      continue;
    }
    const [step, pair] = name.slice("text-".length).split("--");
    if (!variables[`text/${step}`]) {
      problems.push(`--${name} in ${selector} moves text/${step}, which is not a step of the library's type scale.`);
      continue;
    }
    if (pair !== undefined) {
      if (values[`text-${step}`] === undefined)
        problems.push(
          `--${name} in ${selector} gives a line height to a step it does not move; move --text-${step} too.`,
        );
      continue;
    }
    const target = steps.find((candidate) => candidate.value === pixels(value));
    if (target === undefined) {
      problems.push(
        `--${name} in ${selector} is ${value}, not a step of the library's type scale (docs/DESIGN.md, "Escala tipográfica").`,
      );
      continue;
    }
    // The utility of a step with a pair reads it, so a moved step keeps the old ratio unless the role moves the pair to
    // the target's, or to `initial` when the target has none and the line height comes from a leading-* or the parent.
    // A step without a pair (`text-13`) emits no line height, and a pair for it would be read by nothing.
    const own = `text-${step}--line-height`;
    const expected =
      tailwind[own] === undefined ? undefined : (tailwind[`text-${target.step}--line-height`] ?? "initial");
    if (values[own] !== expected) {
      problems.push(
        expected === undefined
          ? `--${own} in ${selector} is a line height text-${step} does not read; leave it out.`
          : `--${own} in ${selector} is ${values[own] ?? "missing"}; text-${step} moved to text/${target.step} takes ${expected}.`,
      );
    }
  }
  return problems;
}

/** Returns one message per difference between the library variables and index.css; empty when they agree. */
export function tokenProblems(variables, source, familiesOf, tailwind = {}, themes = {}) {
  const modeProblems = [];
  for (const [axis, modes] of Object.entries(themes)) {
    for (const mode of modes) {
      if (axis !== "mode" || !["Light", "Dark"].includes(mode)) {
        modeProblems.push(`The library declares ${axis} ${mode}; only Light and Dark are allowed (ADR-0095).`);
      }
    }
  }
  for (const [name, variable] of Object.entries(variables)) {
    if (variable.type !== "color" || !Array.isArray(variable.value)) continue;
    const seenModes = new Set();
    for (const entry of variable.value) {
      const theme = entry.theme ?? {};
      if (!["Light", "Dark"].includes(theme.mode) || Object.keys(theme).some((axis) => axis !== "mode")) {
        modeProblems.push(`${name} has a value outside Light/Dark: ${JSON.stringify(theme)} (ADR-0095).`);
      } else if (seenModes.has(theme.mode)) {
        modeProblems.push(
          `${name} declares ${theme.mode} more than once; each mode must have one color value (ADR-0095).`,
        );
      }
      seenModes.add(theme.mode);
    }
  }
  if (modeProblems.length > 0) return modeProblems;
  const css = source.replace(/\/\*[\s\S]*?\*\//g, "");
  // #1310: the steps Tailwind reads by variable sit in a plain @theme, the rest in @theme inline; both are the theme.
  const themeBlocks = /@theme(?:\s+inline)?\s*{([^}]*)}/g;
  const theme = [...css.matchAll(themeBlocks)].map((m) => m[1]).join("\n");
  const outsideTheme = css.replace(themeBlocks, "");
  const declaring = [...outsideTheme.matchAll(/([^{};]+){([^{}]*)}/g)].filter((m) => /--[\w-]+\s*:/.test(m[2]));
  // #1310: a role of the scale (docs/DESIGN.md, "Papéis da escala") only moves type steps and the spacing unit; it is
  // checked by roleProblems, not as a palette.
  const isRole = (body) => Object.keys(declarations(body)).every((name) => ROLE_TOKEN.test(name));
  const roles = declaring.filter((m) => isRole(m[2]));
  const blocks = declaring.filter((m) => !isRole(m[2]));
  const roots = blocks.filter((m) => m[1].trim() === ":root");
  const darks = blocks.filter((m) => m[1].trim() === '[data-theme="dark"]');
  const hasModes = Object.values(variables).some((v) => v.type === "color" && Array.isArray(v.value));
  const rootNames = new Set(roots.flatMap((m) => Object.keys(declarations(m[2]))));
  // #716: a surface in another palette, as what floats over a page, is a block that only points tokens at others of
  // :root (`var(--x)`, or a color derived from one), so every value still comes from the library.
  const pointsAtRoot = (value) =>
    !value.includes("#") &&
    [...value.matchAll(/var\(--([\w-]+)\)/g)].length > 0 &&
    [...value.matchAll(/var\(--([\w-]+)\)/g)].every((m) => rootNames.has(m[1]));
  const valued = blocks.filter(
    (m) =>
      [":root", ...(hasModes ? ['[data-theme="dark"]'] : [])].includes(m[1].trim()) ||
      !Object.values(declarations(m[2])).every(pointsAtRoot),
  );
  const selectors = valued.map((m) => m[1].trim());
  if (hasModes && (roots.length !== 1 || darks.length !== 1 || selectors.length !== 2)) {
    return [
      "index.css must declare exactly one :root (Light) and one [data-theme=dark] (Dark) palette; other blocks may only reference declared tokens (ADR-0095).",
    ];
  }
  if (!hasModes && (roots.length !== 1 || selectors.length !== 1)) {
    const extra = selectors.filter((s, i) => !(s === ":root" && i === selectors.indexOf(":root")));
    return [
      `index.css declares tokens in ${extra.map((s) => `\`${s}\``).join(", ")}; keep a single :root block, the library has only the Light mode (docs/DESIGN.md).`,
    ];
  }
  const root = declarations(roots[0][2]);
  const themed = declarations(theme);
  const problems = roles.flatMap((m) =>
    roleProblems(m[1].trim().replace(/\s+/g, " "), declarations(m[2]), variables, tailwind),
  );
  const palettes = [{ mode: "Light", values: root, where: "index.css", suffix: "" }];
  if (hasModes)
    palettes.push({ mode: "Dark", values: declarations(darks[0][2]), where: "[data-theme=dark]", suffix: " [Dark]" });
  const colorValue = (variable, mode) =>
    Array.isArray(variable?.value)
      ? variable.value.find((entry) => entry.theme?.mode === mode)?.value
      : mode === "Light"
        ? variable?.value
        : undefined;

  for (const { mode, values, where, suffix } of palettes) {
    for (const [name, value] of Object.entries(values)) {
      if (name === "radius" || name === "composer-radius") {
        if (mode === "Dark")
          problems.push(`--${name} in [data-theme=dark] overrides a shared shape token; keep it in :root (ADR-0095).`);
        continue;
      }
      const color = variables[`color/${name}`];
      const expected = colorValue(color, mode);
      if (!color) problems.push(`--${name} in ${where} has no variable in the library (color/${name}).`);
      else if (typeof expected !== "string") problems.push(`color/${name} has no ${mode} value in the library.`);
      else if (expected.toLowerCase() !== value.toLowerCase()) {
        problems.push(`--${name} in ${where} is ${value}; the library has color/${name}${suffix} = ${expected}.`);
      }
    }

    for (const [key, variable] of Object.entries(variables)) {
      const value = colorValue(variable, mode);
      const [group, name] = key.split("/");
      if (group === "color" && !(name in values)) {
        // docs/DESIGN.md: a Tailwind opacity (`ring/50`) is a library variable with the alpha in the hex, no CSS variable.
        const derived = name.match(/^(.+)-(\d+)$/);
        const base = derived && colorValue(variables[`color/${derived[1]}`], mode);
        if (base) {
          const alpha = Math.round((Number(derived[2]) / 100) * 255)
            .toString(16)
            .padStart(2, "0");
          const expected = `${base}${alpha}`;
          if (value?.toLowerCase() !== expected.toLowerCase()) {
            problems.push(
              `${key}${suffix} in the library is ${value}; as ${derived[1]} at ${derived[2]} % it must be ${expected}.`,
            );
          }
        } else {
          problems.push(
            mode === "Light"
              ? `${key} in the library has no --${name} in the :root of index.css; add --${name}: ${value}.`
              : `${key}${suffix} in the library has no --${name} in [data-theme=dark]; add --${name}: ${value}.`,
          );
        }
      }
    }
  }

  const radius = pixels(root.radius ?? "");
  for (const [property, key] of [
    ["radius", "radius/lg"],
    ["composer-radius", "radius/composer"],
  ]) {
    const value = variables[key]?.value;
    if (value === undefined) continue;
    const css = pixels(root[property] ?? "");
    if (Number.isNaN(css)) {
      problems.push(
        `--${property} in index.css is ${root[property]}; write it in px or rem, the units the check compares.`,
      );
    } else if (css !== value) {
      problems.push(`--${property} in index.css is ${css} px; the library has ${key} = ${value}.`);
    }
  }
  // The other sizes are --radius times the shadcn multipliers of the @theme block; var(--radius) is a multiplier of 1.
  for (const [key, { value }] of Object.entries(variables)) {
    const [group, size] = key.split("/");
    if (group !== "radius" || size === "full" || size === "composer") continue;
    const rule = themed[`radius-${size}`];
    if (rule === undefined) {
      problems.push(`${key} in the library has no --radius-${size} in the @theme of index.css.`);
      continue;
    }
    if (Number.isNaN(radius)) continue;
    const multiplier = rule === "var(--radius)" ? 1 : Number(rule.match(/^calc\(var\(--radius\) \* ([\d.]+)\)$/)?.[1]);
    if (key === "radius/lg" && multiplier === 1) continue; // already compared above, as --radius
    const css = round(radius * multiplier);
    if (css !== value) problems.push(`--radius-${size} in index.css is ${css} px; the library has ${key} = ${value}.`);
  }

  for (const role of ["sans", "serif"]) {
    const font = variables[`font/${role}`]?.value;
    if (font === undefined) continue;
    // @fontsource-variable names the family "<name> Variable".
    const family = (themed[`font-${role}`] ?? "").split(",")[0].trim().replaceAll('"', "");
    if (family.replace(/ Variable$/, "") !== font) {
      problems.push(`font/${role} in the library is "${font}"; --font-${role} in index.css starts with "${family}".`);
      continue;
    }
    const slug = font.toLowerCase().replaceAll(" ", "-");
    const specifier = css.match(new RegExp(`@import "(@fontsource(?:-variable)?/${slug}(?:/[^"]*)?)"`))?.[1];
    if (specifier === undefined) {
      problems.push(
        `font/${role} in the library is "${font}", and index.css imports no @fontsource package for it (@fontsource/${slug}).`,
      );
      continue;
    }
    const served = familiesOf(specifier);
    if (!served.includes(family)) {
      problems.push(
        `font/${role} in the library is "${font}"; --font-${role} in index.css starts with "${family}", which ${specifier} does not declare (${served.map((f) => `"${f}"`).join(", ")}).`,
      );
    }
  }
  // #225: the type scale. A step the CSS does not declare is Tailwind's (`text-xs`); line heights are ratios, as the
  // lineHeight of the library, and sizes are px or rem.
  for (const [group, unit] of [
    ["text", "px"],
    ["leading", ""],
  ]) {
    const read = (value) => (unit === "px" ? pixels(value) : /^\d*\.?\d+$/.test(value) ? Number(value) : Number.NaN);
    const fix =
      unit === "px"
        ? "write it in px or rem, the units the check compares."
        : "write it as a ratio of the font size, as the lineHeight of the library.";
    for (const [name, value] of Object.entries(themed)) {
      if (!name.startsWith(`${group}-`) || name.includes("--")) continue;
      const step = name.slice(group.length + 1);
      if (!variables[`${group}/${step}`])
        problems.push(`--${name} in index.css has no variable in the library (${group}/${step}).`);
      else if (Number.isNaN(read(value))) problems.push(`--${name} in index.css is ${value}; ${fix}`);
    }
    for (const [key, { value }] of Object.entries(variables)) {
      const [keyGroup, step] = key.split("/");
      if (keyGroup !== group) continue;
      const name = `${group}-${step}`;
      const [where, css] = name in themed ? ["index.css", themed[name]] : ["the Tailwind theme", tailwind[name]];
      if (css === undefined) {
        problems.push(
          `${key} in the library has no --${name} in the @theme of index.css nor in the Tailwind theme; add --${name}: ${value}${unit}.`,
        );
        continue;
      }
      const actual = round(read(css) * 1000) / 1000;
      if (!Number.isNaN(actual) && actual !== value) {
        problems.push(
          `--${name} ${where === "index.css" ? "in" : "of"} ${where} is ${actual}${unit && ` ${unit}`}; the library has ${key} = ${value}.`,
        );
      }
    }
  }
  return problems;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const library = JSON.parse(read("design/spike-pen/agora.lib.pen"));
  const problems = tokenProblems(
    library.variables,
    read("apps/web/src/index.css"),
    fontsourceFamilies,
    tailwindTheme(),
    library.themes,
  );
  if (problems.length > 0) {
    console.error(problems.join("\n"));
    console.error(
      "The library is the source of the tokens (ADR-0028): change the value in design/spike-pen/build-lib.mjs, run it, and copy it to apps/web/src/index.css.",
    );
  }
  const variables = JSON.parse(read("design/spike-pen/agora.lib.pen")).variables;
  const steps = new Set(
    Object.keys(variables)
      .filter((key) => key.startsWith("text/"))
      .map((key) => key.slice("text/".length)),
  );
  const literals = [
    ...webSources()
      .filter(({ path, source }) => !path.endsWith("/wordmark.tsx") && /\bfont-serif\b/.test(source))
      .map(
        ({ path }) =>
          `${path}: serif is reserved for the wordmark; use Figtree for interface text (ADR-0093, ADR-0096).`,
      ),
    ...typeLiteralProblems(webSources(), declaredTokens(read("apps/web/src/index.css"))),
    ...scaleLiteralProblems(webSources(), steps),
  ];
  if (literals.length > 0) console.error(literals.join("\n"));
  if (problems.length > 0 || literals.length > 0) process.exit(1);
}
