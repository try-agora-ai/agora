import { describe, expect, it } from "vitest";
import { parseOperationQuery, rankOperations, type SearchableOperation, termsOf } from "./operation-search.ts";

const op = (name: string, description: string | null, inputSchema: Record<string, unknown> = {}) => ({
  name,
  description,
  inputSchema,
});

const linear: SearchableOperation[] = [
  op("linear_acme__list_issues", "List the issues of a team."),
  op("linear_acme__create_issue", "Create an issue in a team.", {
    properties: { title: { description: "The title" }, teamId: { description: "The team" } },
  }),
  op("linear_acme__list_projects", "List the projects of the workspace."),
  op("linear_acme__update_cycle", "Change a cycle.", {
    properties: { cycle: { $ref: "#/$defs/Cycle" } },
    $defs: { Cycle: { properties: { milestone: { description: "Its milestone" } } } },
  }),
  op("github_parygon__create_pull_request", "Open a pull request.", {}),
];
const names = (found: SearchableOperation[]) => found.map((each) => each.name);

describe("parseOperationQuery", () => {
  // fails if: `select:` loses a name, keeps a blank one or a repeated one, or words are taken for names
  it.each([
    ["select:linear_acme__create_issue", { kind: "select", names: ["linear_acme__create_issue"] }],
    ["  SELECT: a , b,,a ", { kind: "select", names: ["a", "b"] }],
    ["select:", { kind: "select", names: [] }],
    ["create Linear issue", { kind: "words", terms: ["create", "linear", "issue"] }],
    ["", { kind: "words", terms: [] }],
  ] as const)("%j", (query, expected) => {
    expect(parseOperationQuery(query)).toEqual(expected);
  });
});

describe("termsOf", () => {
  it("splits snake case, camel case and accents stay letters", () => {
    expect(termsOf("linear_acme__createIssue teamId café")).toEqual([
      "linear",
      "acme",
      "create",
      "issue",
      "team",
      "id",
      "café",
    ]);
  });
});

describe("rankOperations", () => {
  // fails if: the best match is not first, or an operation sharing no word with the query is returned
  it("finds by the words of the name and description, the best first", () => {
    expect(names(rankOperations(termsOf("create issue"), linear, 5))).toEqual([
      "linear_acme__create_issue",
      "linear_acme__list_issues",
      "github_parygon__create_pull_request",
    ]);
  });

  it("finds by an argument, following a $ref of the schema", () => {
    expect(names(rankOperations(termsOf("milestone"), linear, 5))).toEqual(["linear_acme__update_cycle"]);
    expect(names(rankOperations(termsOf("title"), linear, 5))).toEqual(["linear_acme__create_issue"]);
  });

  it("returns at most `limit`, and nothing for no words or no match", () => {
    expect(rankOperations(termsOf("list"), linear, 1)).toHaveLength(1);
    expect(rankOperations([], linear, 5)).toEqual([]);
    expect(rankOperations(termsOf("invoice"), linear, 5)).toEqual([]);
  });

  it("survives a schema whose $ref points to itself", () => {
    const loop = op("x__loop", null, {
      properties: { a: { $ref: "#/$defs/A" } },
      $defs: { A: { properties: { a: { $ref: "#/$defs/A" } } } },
    });
    expect(names(rankOperations(termsOf("loop"), [loop], 5))).toEqual(["x__loop"]);
  });
});
