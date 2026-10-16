// Spike #130: a check for .pen screens, after the Zoppy rules token/no-literal and component/variant-listed.
// Usage: node design/spike-pen/check-pen.mjs <screen.pen>... Exits 1 when a rule fails.
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const LIBRARY = "agora";
const AREAS = [
  "Navigation",
  "Room",
  "Conversation",
  "Agents",
  "Library",
  "Collections",
  "Knowledge",
  "Feedback",
  "Controls",
  "Metis",
  "Overlay",
  "People",
  "Work",
  "Brand",
];
// Properties whose value must come from a variable: color, spacing and radius, as in docs/DESIGN.md "Regras".
const TOKEN_PROPERTIES = ["fill", "stroke", "gap", "padding", "cornerRadius"];

const readPen = (file) => JSON.parse(readFileSync(file, "utf8"));

// A descendants entry with `type` replaces the instance child with a whole node tree (pen-schema.md),
// so it goes through every rule like a child; an entry without `type` only overrides properties.
const isReplacement = (props) => props.type !== undefined;

function* walk(nodes, path = "") {
  for (const node of nodes ?? []) {
    const here = `${path}/${node.name ?? node.id}`;
    yield [node, here];
    yield* walk(node.children, here);
    for (const [part, props] of Object.entries(node.descendants ?? {})) {
      if (isReplacement(props)) yield* walk([{ ...props, name: part }], here);
    }
  }
}

// Zero spacing or radius is the absence of a value, not a choice off the scale.
const isAbsence = (property, value) => property !== "fill" && property !== "stroke" && value === 0;
// An image fill points to a file of the repository (the brand scene, #170): an asset, not a color off the tokens.
const isImage = (value) => typeof value === "object" && value?.type === "image";

function literals(node, prefix) {
  const found = [];
  const inspect = (props, part) => {
    for (const property of TOKEN_PROPERTIES) {
      for (const value of [props[property]].flat()) {
        if (value === undefined || isAbsence(property, value) || isImage(value)) continue;
        if (typeof value === "string" && value.startsWith(prefix)) continue;
        found.push({ property, value, part });
      }
    }
  };
  inspect(node);
  for (const [part, props] of Object.entries(node.descendants ?? {})) {
    if (!isReplacement(props)) inspect(props, part);
  }
  return found;
}

function checkLibrary(lib) {
  const findings = [];
  const axesOf = new Map();
  for (const [node, path] of walk(lib.children)) {
    for (const l of literals(node, "$")) findings.push(["token/no-literal", path, `${l.property}=${l.value}`]);
    if (!node.reusable) continue;
    const meta = node.metadata;
    if (meta?.type !== LIBRARY) {
      findings.push(["component/metadata", path, "reusable without agora metadata"]);
      continue;
    }
    const [area] = meta.component.split(" / ");
    if (!AREAS.includes(area)) findings.push(["component/area", path, `unknown area ${area}`]);
    const variant = Object.entries(meta.variant ?? {})
      .map(([k, v]) => `${k}=${v}`)
      .join(", ");
    if (node.name !== `${meta.component} / ${variant}`) findings.push(["component/name", path, "name ≠ metadata"]);
    const axes = Object.keys(meta.variant ?? {})
      .sort()
      .join(",");
    if (axesOf.has(meta.component) && axesOf.get(meta.component) !== axes) {
      findings.push(["component/variant-listed", path, `axes ${axes} ≠ ${axesOf.get(meta.component)}`]);
    }
    axesOf.set(meta.component, axes);
  }
  return findings;
}

function checkScreen(file) {
  const doc = readPen(file);
  const relative = doc.imports?.[LIBRARY];
  if (relative === undefined) return [["library/import", file, `no "${LIBRARY}" import`]];
  const libFile = resolve(dirname(file), relative);
  if (!existsSync(libFile)) return [["library/import", file, `${relative} not found`]];
  const lib = readPen(libFile);
  const components = new Map([...walk(lib.children)].filter(([n]) => n.reusable).map(([n]) => [n.id, n.metadata]));
  const listed = new Map();
  for (const meta of components.values()) {
    if (!meta?.variant) continue;
    const axes = listed.get(meta.component) ?? {};
    for (const [axis, value] of Object.entries(meta.variant)) axes[axis] = [...new Set([...(axes[axis] ?? []), value])];
    listed.set(meta.component, axes);
  }

  const findings = checkLibrary(lib).map(([rule, path, detail]) => [rule, `${relative}${path}`, detail]);
  for (const name of Object.keys(doc.variables ?? {}))
    findings.push(["token/no-literal", file, `own variable ${name}`]);
  for (const [node, path] of walk(doc.children)) {
    for (const l of literals(node, `$${LIBRARY}:`)) {
      findings.push(["token/no-literal", path, `${l.part ? `${l.part}.` : ""}${l.property}=${l.value}`]);
    }
    if (node.reusable) findings.push(["component/from-library", path, "component defined in the screen"]);
    if (node.type !== "ref") continue;
    const id = String(node.ref).startsWith(`${LIBRARY}:`) ? node.ref.slice(LIBRARY.length + 1) : undefined;
    const meta = id && components.get(id);
    if (!meta) {
      findings.push(["component/from-library", path, `ref ${node.ref} is not an agora component`]);
      continue;
    }
    // Screen markup in the Zoppy style: an instance may state its variant; it must be one the library lists.
    const axes = listed.get(meta.component) ?? {};
    for (const [axis, value] of Object.entries(node.metadata?.variant ?? {})) {
      if (!axes[axis]?.includes(value)) {
        findings.push(["component/variant-listed", path, `${axis}=${value}, expected ${axes[axis]?.join(" | ")}`]);
      }
    }
  }
  return findings;
}

const files = process.argv.slice(2);
if (files.length === 0) {
  process.stderr.write("usage: node design/spike-pen/check-pen.mjs <screen.pen>...\n");
  process.exit(2);
}
let failed = false;
for (const file of files) {
  const findings = checkScreen(file);
  process.stdout.write(`${file}: ${findings.length === 0 ? "ok" : `${findings.length} finding(s)`}\n`);
  for (const [rule, path, detail] of findings) process.stdout.write(`  ${rule}  ${path}  ${detail}\n`);
  failed ||= findings.length > 0;
}
process.exit(failed ? 1 : 0);
