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
];
/** Keywords whose value is a list of schemas. */
const SCHEMA_LIST = ["anyOf", "oneOf", "allOf", "prefixItems"];
/** Keywords whose value maps names to schemas. */
const SCHEMA_MAP = ["patternProperties", "$defs", "definitions", "dependentSchemas"];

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
  return problemIn(schema, schema);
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
function problemIn(schema: unknown, root: Record<string, unknown>): string | null {
  if (typeof schema === "boolean") return null;
  if (!isObject(schema)) return "The input schema has a subschema that is not an object.";
  if (Array.isArray(schema.type) && schema.type.length === 0) return "The input schema has an empty list of types.";
  const types = Array.isArray(schema.type) ? schema.type : schema.type === undefined ? [] : [schema.type];
  const unknown = types.find((type) => typeof type !== "string" || !TYPES.has(type));
  if (unknown !== undefined) return `The input schema has an unknown type "${String(unknown)}".`;
  if (schema.$ref !== undefined && (typeof schema.$ref !== "string" || !resolves(schema.$ref, root))) {
    return `The input schema refers to "${String(schema.$ref)}", which it does not define.`;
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
  ];
  for (const child of children) {
    const problem = problemIn(child, root);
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

const isNames = (value: unknown) => Array.isArray(value) && value.every((each) => typeof each === "string");

/** Whether `ref` is a pointer inside the schema itself (`#` or `#/…`) that reaches a schema. */
function resolves(ref: string, root: Record<string, unknown>): boolean {
  if (ref === "#") return true;
  if (!ref.startsWith("#/")) return false;
  let at: unknown = root;
  for (const raw of ref.slice(2).split("/")) {
    const key = raw.replaceAll("~1", "/").replaceAll("~0", "~");
    if (!isObject(at) || !(key in at)) return false;
    at = at[key];
  }
  return isSchema(at);
}
