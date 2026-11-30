import { describe, expect, it } from "vitest";
import { classifyOperation } from "./classify-operation.ts";

describe("classifying an operation by its server's annotations and its name (ADR-0168)", () => {
  // fails if: a hint alone, or a verb the hint contradicts, widens an operation, or a sensitive verb is not sensitive (ADR-0168)
  it.each([
    // "Read" only with the server's hint and a read verb agreeing.
    { name: "list_issues", readOnlyHint: true, expected: { access: "read", source: "annotation" } },
    { name: "searchDocuments", readOnlyHint: true, expected: { access: "read", source: "annotation" } },
    // A false hint never turns a write into a read that runs.
    { name: "create_issue", readOnlyHint: true, expected: { access: "write", source: "verb" } },
    { name: "issues", readOnlyHint: true, expected: null },
    // A write verb anywhere in the name wins over a read verb before it, whatever the hint.
    { name: "get_or_create_issue", readOnlyHint: true, expected: { access: "write", source: "verb" } },
    { name: "list_and_update_issues", readOnlyHint: true, expected: { access: "write", source: "verb" } },
    { name: "delete_issue", readOnlyHint: true, expected: { access: "sensitive", source: "verb" } },
    // A read verb the server does not confirm is a write.
    { name: "get_issue", readOnlyHint: false, expected: { access: "write", source: "verb" } },
    { name: "deleteIssue", readOnlyHint: false, expected: { access: "sensitive", source: "verb" } },
    { name: "send-email", readOnlyHint: false, expected: { access: "sensitive", source: "verb" } },
    { name: "refund_payment", readOnlyHint: false, expected: { access: "sensitive", source: "verb" } },
    { name: "merge_pull_request", readOnlyHint: false, expected: { access: "sensitive", source: "verb" } },
    { name: "deploy", readOnlyHint: false, expected: { access: "sensitive", source: "verb" } },
    { name: "rollback_release", readOnlyHint: false, expected: { access: "sensitive", source: "verb" } },
    { name: "pay_invoice", readOnlyHint: false, expected: { access: "sensitive", source: "verb" } },
    { name: "charge_customer", readOnlyHint: false, expected: { access: "sensitive", source: "verb" } },
    { name: "cancel_subscription", readOnlyHint: false, expected: { access: "sensitive", source: "verb" } },
    { name: "publish_post", readOnlyHint: false, expected: { access: "sensitive", source: "verb" } },
    { name: "create_issue", readOnlyHint: false, expected: { access: "write", source: "verb" } },
    { name: "update_issue", readOnlyHint: false, expected: { access: "write", source: "verb" } },
    { name: "issue_comments", readOnlyHint: false, expected: null },
    { name: "sync", readOnlyHint: false, expected: null },
  ])("$name, read-only hint $readOnlyHint: $expected", ({ name, readOnlyHint, expected }) => {
    expect(classifyOperation({ name, readOnlyHint })).toEqual(expected);
  });
});
