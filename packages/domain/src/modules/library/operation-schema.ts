// #1402 (P7, P10, ADR-0063): whether the run can offer an operation with the input schema its server listed. The
// providers take only an object at the top, and the run validates every call's arguments against the schema: a schema
// of another type, with a type no validator knows or a reference to nothing, would fail every call or the whole request
// to the model, every other tool with it. Such an operation is not offered, and the Tool's page says why.

const TYPES = new Set(["object", "array", "string", "number", "integer", "boolean", "null"]);

/** Keywords whose value is one schema. */
const ONE_SCHEMA = [
  "items",
  "additionalItems",
  "additionalProperties",
  "unevaluatedItems",
  "unevaluatedProperties",
  "propertyNames",
  "contains",
  "not",
  "if",
  "then",
  "else",
  "contentSchema",
];
/** Keywords whose value is a list of schemas. */
const SCHEMA_LIST = ["anyOf", "oneOf", "allOf", "prefixItems"];
/** Keywords whose value maps names to schemas. */
const SCHEMA_MAP = ["patternProperties", "$defs", "definitions", "dependentSchemas"];

/**
 * Keywords whose reference or anchor resolves by identifiers or by the dynamic scope, which the run's validator resolves
 * otherwise than a pointer inside the schema; rare in the tools of an MCP server, so refused rather than guessed.
 */
const UNRESOLVED = ["$id", "$anchor", "$dynamicRef", "$recursiveRef", "$dynamicAnchor", "$recursiveAnchor"];

/** Annotations whose value is text, or true or false. */
const TEXTS = ["title", "description", "$comment", "$schema", "contentEncoding", "contentMediaType"];
const FLAGS = ["readOnly", "writeOnly", "deprecated"];

/** How deep and how large an input schema may be: past that it is not walked, and the operation is not offered. */
const MAX_DEPTH = 64;
const MAX_SUBSCHEMAS = 10_000;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A schema of JSON Schema: an object, or `true` or `false`. */
const isSchema = (value: unknown) => typeof value === "boolean" || isObject(value);

/**
 * Keywords the providers refuse at the top of a tool's input schema: Anthropic and OpenAI take only a plain object
 * there, and one tool they refuse fails the whole request, every other tool with it.
 */
const NOT_AT_TOP = ["anyOf", "oneOf", "allOf", "not", "$ref", "enum", "const", "if"];

/** Whether `pattern` compiles as the run's validator compiles it: an ECMAScript expression, with Unicode. */
function compiles(pattern: unknown): boolean {
  if (typeof pattern !== "string") return false;
  try {
    new RegExp(pattern, "u");
    return true;
  } catch {
    return false;
  }
}

/** Why the run cannot offer an operation with `schema`, for the Owner to read; `null` when it can. */
export function operationSchemaProblem(schema: Record<string, unknown>): string | null {
  if (schema.type !== undefined && schema.type !== "object") return "The input schema is not an object at the top.";
  const combined = NOT_AT_TOP.find((key) => key in schema);
  if (combined !== undefined) {
    return `The input schema combines schemas at the top (${combined}), which the models do not take.`;
  }
  return problemIn(schema, schema, 0, { subschemas: 0 });
}

/** Keywords whose value is a whole number of zero or more. */
const COUNTS = [
  "minLength",
  "maxLength",
  "minItems",
  "maxItems",
  "minProperties",
  "maxProperties",
  "minContains",
  "maxContains",
];
/** Keywords whose value is a number; `exclusiveMinimum` and `exclusiveMaximum` were true or false before draft 6. */
const NUMBERS = ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum"];

/**
 * #1402: what is wrong with one schema of the input schema, its subschemas walked: every keyword of JSON Schema whose
 * value has a form (a schema, a list or a map of schemas, a type, a number, a pattern, a reference) is checked for it,
 * since the run's validator (TypeBox, in pi) compiles most malformed ones without a word and then refuses every call,
 * or a provider refuses the whole request. A keyword it does not know is left alone, as the validators do.
 */
function problemIn(
  schema: unknown,
  root: Record<string, unknown>,
  depth: number,
  walked: { subschemas: number },
): string | null {
  if (depth > MAX_DEPTH) return `The input schema is nested deeper than ${MAX_DEPTH} levels.`;
  walked.subschemas++;
  if (walked.subschemas > MAX_SUBSCHEMAS) return `The input schema has more than ${MAX_SUBSCHEMAS} subschemas.`;
  if (typeof schema === "boolean") return null;
  if (!isObject(schema)) return "The input schema has a subschema that is not an object.";
  const unresolved = UNRESOLVED.find((key) => key in schema);
  if (unresolved !== undefined) return `The input schema uses ${unresolved}, which the run does not resolve.`;
  if (Array.isArray(schema.type) && schema.type.length === 0) return "The input schema has an empty list of types.";
  const types = Array.isArray(schema.type) ? schema.type : schema.type === undefined ? [] : [schema.type];
  const unknown = types.find((type) => typeof type !== "string" || !TYPES.has(type));
  if (unknown !== undefined) return `The input schema has an unknown type "${String(unknown)}".`;
  if (new Set(types).size !== types.length) return "The input schema has a list of types with one repeated.";
  if (schema.$ref !== undefined) {
    const problem = refProblem(schema.$ref, root);
    if (problem !== null) return problem;
  }
  // #1402: a pattern that does not compile fails the validator on every call, as a type it does not know.
  const patterns = [
    ...("pattern" in schema ? [schema.pattern] : []),
    ...Object.keys(isObject(schema.patternProperties) ? schema.patternProperties : {}),
  ];
  const broken = patterns.find((pattern) => !compiles(pattern));
  if (broken !== undefined) return `The input schema has a pattern that does not compile: "${String(broken)}".`;
  const form = formProblem(schema);
  if (form !== null) return form;
  const children = [
    ...ONE_SCHEMA.flatMap((key) =>
      key === "items" && Array.isArray(schema[key]) ? schema[key] : key in schema ? [schema[key]] : [],
    ),
    ...SCHEMA_LIST.flatMap((key) => (Array.isArray(schema[key]) ? schema[key] : [])),
    ...["properties", ...SCHEMA_MAP].flatMap((key) => {
      const value = schema[key];
      return isObject(value) ? Object.values(value) : [];
    }),
    // Draft 7's `dependencies`: a schema, or a list of names, by property.
    ...(isObject(schema.dependencies) ? Object.values(schema.dependencies).filter((each) => !Array.isArray(each)) : []),
  ];
  for (const child of children) {
    const problem = problemIn(child, root, depth + 1, walked);
    if (problem !== null) return problem;
  }
  return null;
}

/** What is wrong with the form of the keywords of `schema` itself, before its subschemas are walked. */
function formProblem(schema: Record<string, unknown>): string | null {
  for (const key of ONE_SCHEMA) {
    if (!(key in schema)) continue;
    const value = schema[key];
    // `items` as a list is the tuple form before draft 2020-12.
    const schemas = key === "items" && Array.isArray(value) ? value : [value];
    if (!schemas.every(isSchema)) return `The input schema has ${key} that is not a schema.`;
  }
  for (const key of SCHEMA_LIST) {
    if (!(key in schema)) continue;
    const value = schema[key];
    if (!Array.isArray(value) || value.length === 0 || !value.every(isSchema)) {
      return `The input schema has ${key} that is not a list of schemas.`;
    }
  }
  if (schema.properties !== undefined) {
    if (!isObject(schema.properties)) return "The input schema has properties that are not an object.";
    if (!Object.values(schema.properties).every(isSchema)) {
      return "The input schema has a property schema that is not an object.";
    }
  }
  for (const key of SCHEMA_MAP) {
    if (!(key in schema)) continue;
    const value = schema[key];
    if (!isObject(value) || !Object.values(value).every(isSchema)) {
      return `The input schema has ${key} that is not a map of schemas.`;
    }
  }
  if (schema.required !== undefined && !isNames(schema.required)) {
    return "The input schema has a required list that is not a list of names.";
  }
  if (schema.dependentRequired !== undefined) {
    const value = schema.dependentRequired;
    if (!isObject(value) || !Object.values(value).every(isNames)) {
      return "The input schema has dependentRequired that is not a map of lists of names.";
    }
  }
  if (schema.dependencies !== undefined) {
    const value = schema.dependencies;
    if (!isObject(value) || !Object.values(value).every((each) => isSchema(each) || isNames(each))) {
      return "The input schema has dependencies that is not a map of schemas or lists of names.";
    }
  }
  for (const key of TEXTS) {
    if (schema[key] !== undefined && typeof schema[key] !== "string")
      return `The input schema has ${key} of the wrong type.`;
  }
  for (const key of FLAGS) {
    if (schema[key] !== undefined && typeof schema[key] !== "boolean") {
      return `The input schema has ${key} of the wrong type.`;
    }
  }
  if (schema.examples !== undefined && !Array.isArray(schema.examples)) {
    return "The input schema has examples of the wrong type.";
  }
  if (schema.enum !== undefined && !Array.isArray(schema.enum))
    return "The input schema has an enum that is not a list.";
  for (const key of COUNTS) {
    const value = schema[key];
    if (value !== undefined && !(Number.isInteger(value) && Number(value) >= 0)) {
      return `The input schema has ${key} that is not a whole number of zero or more.`;
    }
  }
  for (const key of NUMBERS) {
    const value = schema[key];
    const draft4 = typeof value === "boolean" && key.startsWith("exclusive");
    if (value !== undefined && !draft4 && !(typeof value === "number" && Number.isFinite(value))) {
      return `The input schema has ${key} that is not a number.`;
    }
  }
  const step = schema.multipleOf;
  if (step !== undefined && !(typeof step === "number" && Number.isFinite(step) && step > 0)) {
    return "The input schema has multipleOf that is not a number above zero.";
  }
  if (schema.uniqueItems !== undefined && typeof schema.uniqueItems !== "boolean") {
    return "The input schema has uniqueItems that is not true or false.";
  }
  if (schema.format !== undefined && typeof schema.format !== "string") {
    return "The input schema has a format that is not text.";
  }
  return null;
}

/** A list of names, each once. */
const isNames = (value: unknown) =>
  Array.isArray(value) && value.every((each) => typeof each === "string") && new Set(value).size === value.length;

/**
 * What is wrong with the reference `ref`: it must be a pointer inside the schema (`#` or `#/…`) that reaches a schema
 * through the places schemas stand (a property, a definition, an entry of `anyOf`…), not any value of the JSON; and a
 * chain of references that only leads back to itself never reaches one.
 */
function refProblem(ref: unknown, root: Record<string, unknown>): string | null {
  const undefinedRef = `The input schema refers to "${String(ref)}", which it does not define.`;
  if (typeof ref !== "string") return undefinedRef;
  const target = resolveRef(ref, root);
  if (target === undefined) return undefinedRef;
  return returnsToItself(target, root) ? `The input schema refers in a cycle through "${ref}".` : null;
}

/**
 * The subschemas that validate the same value as `schema`: its reference and its applicators (`allOf`, `anyOf`,
 * `oneOf`, `not`, `if`, `then`, `else`, `dependentSchemas`). A path through them never moves into the value, as
 * `properties` or `items` do.
 */
function sameValue(schema: Record<string, unknown>, root: Record<string, unknown>): unknown[] {
  return [
    ...(typeof schema.$ref === "string" ? [resolveRef(schema.$ref, root)] : []),
    ...["allOf", "anyOf", "oneOf"].flatMap((key) => (Array.isArray(schema[key]) ? schema[key] : [])),
    ...["not", "if", "then", "else"].flatMap((key) => (key in schema ? [schema[key]] : [])),
    ...(isObject(schema.dependentSchemas) ? Object.values(schema.dependentSchemas) : []),
  ];
}

/** Per input schema, the subschemas from which validating a value never comes back to itself, shared by its refs. */
const clearedOf = new WeakMap<object, Set<object>>();

/**
 * #1402: whether validating a value by `start` comes back to a schema on the way without moving into the value, so the
 * validator would check the same value by the same schema again and again: a cycle of references, direct or through
 * an applicator. Walked with a stack of its own, so a long chain of references cannot overflow the call stack, and
 * what one reference cleared is not walked again for the next.
 */
function returnsToItself(start: unknown, root: Record<string, unknown>): boolean {
  if (!isObject(start)) return false;
  const cleared = clearedOf.get(root) ?? new Set<object>();
  clearedOf.set(root, cleared);
  const onPath = new Set<object>();
  const stack: Array<{ node: Record<string, unknown>; next: unknown[] }> = [];
  const enter = (node: Record<string, unknown>) => {
    onPath.add(node);
    stack.push({ node, next: sameValue(node, root) });
  };
  if (cleared.has(start)) return false;
  enter(start);
  while (stack.length > 0) {
    const top = stack[stack.length - 1];
    if (top === undefined) break;
    const child = top.next.pop();
    if (child === undefined && top.next.length === 0) {
      stack.pop();
      onPath.delete(top.node);
      cleared.add(top.node);
      continue;
    }
    if (!isObject(child) || cleared.has(child)) continue;
    if (onPath.has(child)) return true;
    enter(child);
  }
  return false;
}

/** Keywords whose value maps names to schemas, for a pointer. */
const MAP_KEYWORDS = ["properties", ...SCHEMA_MAP, "dependencies"];

/** The schema the pointer `ref` reaches inside `root`, through the places schemas stand; `undefined` when none. */
function resolveRef(ref: string, root: Record<string, unknown>): unknown {
  if (ref === "#") return root;
  if (!ref.startsWith("#/")) return undefined;
  // RFC 6901, section 6, as the run's validator reads it: the fragment is decoded whole, then split, so an encoded `/`
  // splits as one.
  let pointer: string;
  try {
    pointer = decodeURIComponent(ref.slice(2));
  } catch {
    return undefined;
  }
  const segments: string[] = [];
  for (const raw of pointer.split("/")) {
    // RFC 6901: `~` is only `~0` or `~1`.
    if (/~(?![01])/.test(raw)) return undefined;
    segments.push(raw.replaceAll("~1", "/").replaceAll("~0", "~"));
  }
  let at: unknown = root;
  for (let index = 0; index < segments.length; ) {
    const key = segments[index] ?? "";
    if (!isObject(at) || !Object.hasOwn(at, key)) return undefined;
    const value = at[key];
    const next = segments[index + 1];
    if (MAP_KEYWORDS.includes(key)) {
      if (next === undefined || !isObject(value) || !Object.hasOwn(value, next)) return undefined;
      at = value[next];
      index += 2;
    } else if (SCHEMA_LIST.includes(key) || (key === "items" && Array.isArray(value))) {
      if (next === undefined || !Array.isArray(value) || !/^(0|[1-9]\d*)$/.test(next)) return undefined;
      at = value[Number(next)];
      index += 2;
    } else if (ONE_SCHEMA.includes(key)) {
      at = value;
      index += 1;
    } else {
      return undefined;
    }
    if (!isSchema(at)) return undefined;
  }
  return at;
}
