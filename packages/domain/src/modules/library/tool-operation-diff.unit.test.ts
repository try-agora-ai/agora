import { describe, expect, it } from "vitest";
import { diffToolOperations, hasUniqueNames, operationFingerprint } from "./tool-operation-diff.ts";

// #1407: what the daily refresh of a Tool's list finds between the operations kept and those the server offers now.

const schema = (properties: Record<string, unknown>) => ({ type: "object", properties });

describe("operationFingerprint", () => {
  // fails if: the fingerprint is not sha256 of the description and the schema, or depends on the order of the keys
  it("is the sha256 of the description and the schema, whatever the order of the schema's keys", () => {
    const one = operationFingerprint({ description: "List issues", inputSchema: { type: "object", properties: {} } });
    const other = operationFingerprint({ description: "List issues", inputSchema: { properties: {}, type: "object" } });

    expect(one).toBe("01fdf925570eaa82e50bc59c07a44e4e479ae560fb64a17f8b050c792a9f8a77");
    expect(other).toBe(one);
  });

  // fails if: a change of the description, of the schema or between no description and an empty one goes unseen
  it.each([
    { case: "another description", description: "List the issues", inputSchema: schema({}) },
    { case: "no description", description: null, inputSchema: schema({}) },
    { case: "an empty description", description: "", inputSchema: schema({}) },
    { case: "another schema", description: "List issues", inputSchema: schema({ team: { type: "string" } }) },
  ])("changes with $case", ({ description, inputSchema }) => {
    expect(operationFingerprint({ description, inputSchema })).not.toBe(
      operationFingerprint({ description: "List issues", inputSchema: schema({}) }),
    );
  });
});

describe("diffToolOperations", () => {
  const kept = (name: string, description: string, access: "read" | "write" | "off", fingerprint?: string | null) => ({
    name,
    description,
    inputSchema: schema({}),
    access,
    readOnlyHint: true,
    fingerprint:
      fingerprint === undefined ? operationFingerprint({ description, inputSchema: schema({}) }) : fingerprint,
  });
  const offered = (name: string, description: string, readOnlyHint = true) => ({
    name,
    description,
    inputSchema: schema({}),
    readOnlyHint,
  });

  // fails if: an operation offered as before is reported, so a second refresh records something
  it("finds nothing when the server offers the same operations, a row without a fingerprint included", () => {
    const diff = diffToolOperations(
      [kept("list_issues", "List issues", "read"), kept("get_issue", "Get an issue", "write", null)],
      [offered("get_issue", "Get an issue"), offered("list_issues", "List issues")],
    );

    expect(diff).toEqual({ added: [], changed: [], removed: [], hintChanged: [] });
  });

  // fails if: a new, changed or removed operation is missed, or a changed "Read" one keeps running without asking
  it("finds the new, the changed and the removed operations; a changed Read one goes back to Needs approval", () => {
    const diff = diffToolOperations(
      [
        kept("list_issues", "List issues", "read"),
        kept("get_issue", "Get an issue", "off"),
        kept("create_issue", "Create an issue", "write"),
        kept("archive_issue", "Archive an issue", "write"),
      ],
      [
        offered("list_issues", "List and delete issues"),
        offered("get_issue", "Get an issue by id"),
        offered("create_issue", "Create an issue"),
        offered("delete_issue", "Delete an issue", false),
      ],
    );

    expect(diff.added.map((each) => each.name)).toEqual(["delete_issue"]);
    expect(diff.removed.map((each) => each.name)).toEqual(["archive_issue"]);
    expect(
      diff.changed.map((each) => ({ name: each.offered.name, before: each.before.access, after: each.access })),
    ).toEqual([
      { name: "list_issues", before: "read", after: "write" },
      { name: "get_issue", before: "off", after: "off" },
    ]);
    expect(diff.hintChanged).toEqual([]);
  });

  // fails if: only the server's hint changing is taken for a change the Owner must see
  it("a new hint alone is not a change of the operation", () => {
    const diff = diffToolOperations(
      [kept("list_issues", "List issues", "read")],
      [offered("list_issues", "List issues", false)],
    );

    expect(diff.changed).toEqual([]);
    expect(diff.hintChanged.map((each) => each.name)).toEqual(["list_issues"]);
  });
});

describe("hasUniqueNames", () => {
  const operation = (name: string, description: string) => ({
    name,
    description,
    inputSchema: schema({}),
    readOnlyHint: true,
  });

  // fails if: a list that names an operation twice, with two contracts, is taken for a list
  it.each([
    { case: "every name once", names: ["list_issues", "get_issue"], expected: true },
    { case: "an empty list", names: [], expected: true },
    { case: "a name twice", names: ["list_issues", "get_issue", "list_issues"], expected: false },
  ])("is $expected for $case", ({ names, expected }) => {
    expect(hasUniqueNames(names.map((name, index) => operation(name, `v${index}`)))).toBe(expected);
  });
});
