import { describe, expect, it } from "vitest";
import { operationSchemaProblem } from "./operation-schema.ts";

// #1402 (P7, P10): an operation whose input schema the run cannot offer is marked invalid, with the reason the Owner
// reads on the Tool's page.

describe("the input schema of an operation", () => {
  // fails if: a schema the providers or the run's validator would refuse is taken as valid
  it.each([
    {
      name: "an array at the top",
      schema: { type: "array", items: { type: "string" } },
      problem: "The input schema is not an object at the top.",
    },
    {
      name: "a string at the top",
      schema: { type: "string" },
      problem: "The input schema is not an object at the top.",
    },
    {
      name: "a list of types at the top",
      schema: { type: ["object", "null"] },
      problem: "The input schema is not an object at the top.",
    },
    {
      name: "a misspelled type at the top",
      schema: { type: "strng" },
      problem: "The input schema is not an object at the top.",
    },
    {
      name: "a misspelled type inside",
      schema: { type: "object", properties: { title: { type: "strng" } } },
      problem: 'The input schema has an unknown type "strng".',
    },
    {
      name: "a broken reference",
      schema: { type: "object", properties: { team: { $ref: "#/$defs/Team" } } },
      problem: 'The input schema refers to "#/$defs/Team", which it does not define.',
    },
    {
      name: "a reference outside the schema",
      schema: { type: "object", properties: { team: { $ref: "https://example.com/team.json" } } },
      problem: 'The input schema refers to "https://example.com/team.json", which it does not define.',
    },
    {
      name: "properties that are not an object",
      schema: { type: "object", properties: ["title"] },
      problem: "The input schema has properties that are not an object.",
    },
    {
      name: "a property schema that is not an object",
      schema: { type: "object", properties: { title: "string" } },
      problem: "The input schema has a property schema that is not an object.",
    },
    {
      name: "required that is not a list of names",
      schema: { type: "object", required: "title" },
      problem: "The input schema has a required list that is not a list of names.",
    },
    {
      name: "a union at the top",
      schema: { type: "object", anyOf: [{ required: ["id"] }, { required: ["key"] }] },
      problem: "The input schema combines schemas at the top (anyOf), which the models do not take.",
    },
    {
      name: "a one-of at the top without a type",
      schema: { oneOf: [{ type: "object" }, { type: "object" }] },
      problem: "The input schema combines schemas at the top (oneOf), which the models do not take.",
    },
    {
      name: "a reference at the top",
      schema: { $ref: "#/$defs/Input", $defs: { Input: { type: "object" } } },
      problem: "The input schema combines schemas at the top ($ref), which the models do not take.",
    },
    {
      name: "a pattern that does not compile",
      schema: { type: "object", properties: { key: { type: "string", pattern: "([A-Z]+" } } },
      problem: 'The input schema has a pattern that does not compile: "([A-Z]+".',
    },
    {
      name: "a pattern property that does not compile",
      schema: { type: "object", patternProperties: { "^x-(": { type: "string" } } },
      problem: 'The input schema has a pattern that does not compile: "^x-(".',
    },
    {
      name: "a pattern that is not text",
      schema: { type: "object", properties: { key: { type: "string", pattern: 7 } } },
      problem: 'The input schema has a pattern that does not compile: "7".',
    },
    ...[
      ["items", "string"],
      ["additionalProperties", "no"],
      ["not", 3],
      ["contains", []],
      ["propertyNames", null],
    ].map(([keyword, value]) => ({
      name: `${keyword} that is not a schema`,
      schema: { type: "object", properties: { list: { type: "array", [String(keyword)]: value } } },
      problem: `The input schema has ${keyword} that is not a schema.`,
    })),
    {
      name: "items as a list with an entry that is not a schema",
      schema: { type: "object", properties: { pair: { type: "array", items: [{ type: "string" }, "number"] } } },
      problem: "The input schema has items that is not a schema.",
    },
    {
      name: "anyOf that is not a list of schemas",
      schema: { type: "object", properties: { due: { anyOf: { type: "string" } } } },
      problem: "The input schema has anyOf that is not a list of schemas.",
    },
    {
      name: "an empty oneOf",
      schema: { type: "object", properties: { due: { oneOf: [] } } },
      problem: "The input schema has oneOf that is not a list of schemas.",
    },
    {
      name: "$defs that is not a map of schemas",
      schema: { type: "object", $defs: { Team: "object" } },
      problem: "The input schema has $defs that is not a map of schemas.",
    },
    {
      name: "a type list with an unknown type",
      schema: { type: "object", properties: { n: { type: ["integer", "nul"] } } },
      problem: 'The input schema has an unknown type "nul".',
    },
    {
      name: "an empty type list",
      schema: { type: "object", properties: { n: { type: [] } } },
      problem: "The input schema has an empty list of types.",
    },
    {
      name: "a length that is not a whole number",
      schema: { type: "object", properties: { t: { type: "string", maxLength: "10" } } },
      problem: "The input schema has maxLength that is not a whole number of zero or more.",
    },
    {
      name: "a minimum that is not a number",
      schema: { type: "object", properties: { n: { type: "number", minimum: "0" } } },
      problem: "The input schema has minimum that is not a number.",
    },
    {
      name: "a multipleOf of zero",
      schema: { type: "object", properties: { n: { type: "number", multipleOf: 0 } } },
      problem: "The input schema has multipleOf that is not a number above zero.",
    },
    {
      name: "an enum that is not a list",
      schema: { type: "object", properties: { s: { enum: "open" } } },
      problem: "The input schema has an enum that is not a list.",
    },
    {
      name: "uniqueItems that is not true or false",
      schema: { type: "object", properties: { l: { type: "array", uniqueItems: "yes" } } },
      problem: "The input schema has uniqueItems that is not true or false.",
    },
    {
      name: "a format that is not text",
      schema: { type: "object", properties: { d: { type: "string", format: 1 } } },
      problem: "The input schema has a format that is not text.",
    },
    {
      name: "dependentRequired that is not a map of names",
      schema: { type: "object", dependentRequired: { a: "b" } },
      problem: "The input schema has dependentRequired that is not a map of lists of names.",
    },
    {
      name: "a broken reference inside $defs",
      schema: { type: "object", properties: { t: { $ref: "#/$defs/A" } }, $defs: { A: { $ref: "#/$defs/B" } } },
      problem: 'The input schema refers to "#/$defs/B", which it does not define.',
    },
    ...["$id", "$anchor", "$dynamicRef", "$recursiveRef", "$dynamicAnchor", "$recursiveAnchor"].map((keyword) => ({
      name: `${keyword} inside`,
      schema: { type: "object", properties: { t: { [keyword]: keyword === "$recursiveAnchor" ? true : "#x" } } },
      problem: `The input schema uses ${keyword}, which the run does not resolve.`,
    })),
    {
      name: "a cycle of references",
      schema: {
        type: "object",
        properties: { t: { $ref: "#/$defs/A" } },
        $defs: { A: { $ref: "#/$defs/B" }, B: { $ref: "#/$defs/A" } },
      },
      problem: 'The input schema refers in a cycle through "#/$defs/A".',
    },
    {
      name: "a reference to a map, not a schema",
      schema: { type: "object", properties: { t: { $ref: "#/properties" } } },
      problem: 'The input schema refers to "#/properties", which it does not define.',
    },
    {
      name: "a reference with a bad escape",
      schema: { type: "object", properties: { t: { $ref: "#/$defs/a~2b" } }, $defs: { "a~2b": { type: "string" } } },
      problem: 'The input schema refers to "#/$defs/a~2b", which it does not define.',
    },
    {
      name: "a repeated type",
      schema: { type: "object", properties: { n: { type: ["integer", "integer"] } } },
      problem: "The input schema has a list of types with one repeated.",
    },
    {
      name: "a repeated required name",
      schema: { type: "object", required: ["a", "a"] },
      problem: "The input schema has a required list that is not a list of names.",
    },
    ...[
      ["title", 1],
      ["description", ["x"]],
      ["$comment", false],
      ["$schema", 7],
      ["examples", "x"],
      ["readOnly", "yes"],
      ["deprecated", 1],
      ["contentMediaType", 2],
    ].map(([keyword, value]) => ({
      name: `${keyword} of the wrong type`,
      schema: { type: "object", properties: { t: { type: "string", [String(keyword)]: value } } },
      problem: `The input schema has ${keyword} of the wrong type.`,
    })),
    {
      name: "dependencies with an entry that is neither a schema nor names",
      schema: { type: "object", dependencies: { a: 3 } },
      problem: "The input schema has dependencies that is not a map of schemas or lists of names.",
    },
    {
      name: "a contentSchema that is not a schema",
      schema: { type: "object", properties: { t: { type: "string", contentSchema: "json" } } },
      problem: "The input schema has contentSchema that is not a schema.",
    },
    {
      name: "a nesting deeper than 64",
      schema: {
        type: "object",
        properties: {
          t: Array.from({ length: 70 }).reduce<object>((inner) => ({ type: "array", items: inner }), {
            type: "string",
          }),
        },
      },
      problem: "The input schema is nested deeper than 64 levels.",
    },
    {
      name: "a cycle through allOf",
      schema: {
        type: "object",
        properties: { t: { $ref: "#/$defs/A" } },
        $defs: { A: { allOf: [{ $ref: "#/$defs/A" }] } },
      },
      problem: 'The input schema refers in a cycle through "#/$defs/A".',
    },
    {
      name: "a percent-encoded slash, which the validator decodes before splitting",
      schema: { type: "object", properties: { t: { $ref: "#/$defs/a%2Fb" } }, $defs: { "a/b": { type: "string" } } },
      problem: 'The input schema refers to "#/$defs/a%2Fb", which it does not define.',
    },
  ])("refuses $name", ({ schema, problem }) => {
    expect(operationSchemaProblem(schema)).toBe(problem);
  });

  // fails if: a schema the run offers today is refused
  it.each([
    { name: "an empty schema", schema: {} },
    { name: "an object without properties", schema: { type: "object" } },
    {
      name: "nested objects, arrays and unions",
      schema: {
        type: "object",
        properties: {
          title: { type: "string", description: "The title" },
          labels: { type: "array", items: { type: "string" }, minItems: 0, maxItems: 10, uniqueItems: true },
          pair: { type: "array", items: [{ type: "string" }, true], additionalItems: false },
          amount: { type: "number", minimum: 0, exclusiveMaximum: 100, multipleOf: 0.5 },
          code: { type: "string", minLength: 1, maxLength: 8, format: "uuid", const: "x" },
          due: { anyOf: [{ type: "string", format: "date" }, { type: "null" }] },
          priority: { type: ["integer", "null"], enum: [0, 1, 2, null] },
          key: { type: "string", pattern: "^[A-Z]+-\\d+$" },
          team: { $ref: "#/$defs/Team" },
        },
        required: ["title"],
        additionalProperties: false,
        $defs: { Team: { type: "object", properties: { key: { type: "string" } } } },
        dependentRequired: { title: ["team"] },
      },
    },
    {
      name: "a reference with an escaped slash and an encoded space",
      schema: {
        type: "object",
        properties: { a: { $ref: "#/$defs/a~1b" }, c: { $ref: "#/$defs/c%20d" }, l: { $ref: "#/$defs/L/items/0" } },
        $defs: {
          "a/b": { type: "string" },
          "c d": { type: "string" },
          L: { type: "array", items: [{ type: "string" }] },
        },
      },
    },
    {
      name: "a recursive reference that advances",
      schema: {
        type: "object",
        properties: { node: { $ref: "#/$defs/Node" } },
        $defs: { Node: { type: "object", properties: { next: { $ref: "#/$defs/Node" } } } },
      },
    },
    {
      name: "a long chain of references without a cycle",
      schema: {
        type: "object",
        properties: { t: { $ref: "#/$defs/D0" } },
        $defs: Object.fromEntries(
          Array.from({ length: 4500 }, (_, index) => [
            `D${index}`,
            index === 4499 ? { type: "string" } : { $ref: `#/$defs/D${index + 1}` },
          ]),
        ),
      },
    },
    {
      name: "a reference to the whole schema",
      schema: { type: "object", properties: { parent: { $ref: "#" } } },
    },
  ])("takes $name", ({ schema }) => {
    expect(operationSchemaProblem(schema)).toBeNull();
  });
});
