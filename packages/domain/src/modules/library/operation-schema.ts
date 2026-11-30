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

function problemIn(schema: unknown, root: Record<string, unknown>): string | null {
  if (!isObject(schema)) return null;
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
  if (schema.required !== undefined) {
    const names = Array.isArray(schema.required) && schema.required.every((each) => typeof each === "string");
    if (!names) return "The input schema has a required list that is not a list of names.";
  }
  if (schema.properties !== undefined) {
    if (!isObject(schema.properties)) return "The input schema has properties that are not an object.";
    if (!Object.values(schema.properties).every(isSchema)) {
      return "The input schema has a property schema that is not an object.";
    }
  }
  const children = [
    ...Object.values(isObject(schema.properties) ? schema.properties : {}),
    ...ONE_SCHEMA.flatMap((key) => (key in schema ? [schema[key]] : [])),
    ...SCHEMA_LIST.flatMap((key) => (Array.isArray(schema[key]) ? schema[key] : [])),
    ...SCHEMA_MAP.flatMap((key) => {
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
