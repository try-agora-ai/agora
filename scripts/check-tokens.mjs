// Checks that the tokens of the web (apps/web/src/index.css) are the variables of the pen.dev library
// (design/spike-pen/agora.lib.pen), the source of the design (ADR-0028). The values are written in
// design/spike-pen/build-lib.mjs; a change goes there first, then the generated library, then index.css.
import { readFileSync } from "node:fs";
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

/** Returns one message per difference between the library variables and index.css; empty when they agree. */
export function tokenProblems(variables, source, familiesOf) {
  const css = source.replace(/\/\*[\s\S]*?\*\//g, "");
  const theme = css.match(/@theme inline\s*{([^}]*)}/)?.[1] ?? "";
  const outsideTheme = css.replace(/@theme inline\s*{[^}]*}/, "");
  const blocks = [...outsideTheme.matchAll(/([^{};]+){([^{}]*)}/g)].filter((m) => /--[\w-]+\s*:/.test(m[2]));
  const selectors = blocks.map((m) => m[1].trim());
  if (selectors.length !== 1 || selectors[0] !== ":root") {
    const extra = selectors.filter((s, i) => !(s === ":root" && i === selectors.indexOf(":root")));
    return [
      `index.css declares tokens in ${extra.map((s) => `\`${s}\``).join(", ")}; keep a single :root block, the library has only the Light mode (docs/DESIGN.md).`,
    ];
  }
  const root = declarations(blocks[0][2]);
  const themed = declarations(theme);
  const problems = [];

  for (const [name, value] of Object.entries(root)) {
    if (name === "radius" || name === "composer-radius") continue;
    const color = variables[`color/${name}`];
    if (!color) problems.push(`--${name} in index.css has no variable in the library (color/${name}).`);
    else if (color.value.toLowerCase() !== value.toLowerCase()) {
      problems.push(`--${name} in index.css is ${value}; the library has color/${name} = ${color.value}.`);
    }
  }

  for (const [key, { value }] of Object.entries(variables)) {
    const [group, name] = key.split("/");
    if (group === "color" && !(name in root)) {
      // docs/DESIGN.md: a Tailwind opacity (`ring/50`) is a library variable with the alpha in the hex, no CSS variable.
      const derived = name.match(/^(.+)-(\d+)$/);
      const base = derived && variables[`color/${derived[1]}`];
      if (base) {
        const alpha = Math.round((Number(derived[2]) / 100) * 255)
          .toString(16)
          .padStart(2, "0");
        const expected = `${base.value}${alpha}`;
        if (value.toLowerCase() !== expected.toLowerCase()) {
          problems.push(
            `${key} in the library is ${value}; as ${derived[1]} at ${derived[2]} % it must be ${expected}.`,
          );
        }
      } else {
        problems.push(`${key} in the library has no --${name} in the :root of index.css; add --${name}: ${value}.`);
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
  return problems;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const problems = tokenProblems(
    JSON.parse(read("design/spike-pen/agora.lib.pen")).variables,
    read("apps/web/src/index.css"),
    fontsourceFamilies,
  );
  if (problems.length > 0) {
    console.error(problems.join("\n"));
    console.error(
      "The library is the source of the tokens (ADR-0028): change the value in design/spike-pen/build-lib.mjs, run it, and copy it to apps/web/src/index.css.",
    );
    process.exit(1);
  }
}
