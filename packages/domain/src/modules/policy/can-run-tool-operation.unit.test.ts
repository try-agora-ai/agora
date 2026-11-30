import { describe, expect, it } from "vitest";
import { canOfferToolOperation, canRunWithoutApproval } from "./can-run-tool-operation.ts";

describe("the access level of an agent on a Tool (ADR-0168)", () => {
  // fails if: "Read only" offers a write, or any level hides a read
  it.each([
    { level: "read_only", access: "read", expected: true },
    { level: "read_only", access: "write", expected: false },
    { level: "read_only", access: "sensitive", expected: false },
    { level: "read_write", access: "read", expected: true },
    { level: "read_write", access: "write", expected: true },
    { level: "read_write", access: "sensitive", expected: true },
    { level: "ask", access: "read", expected: true },
    { level: "ask", access: "write", expected: true },
    { level: "ask", access: "sensitive", expected: true },
  ] as const)("offering a $access operation at $level: $expected", ({ level, access, expected }) => {
    expect(canOfferToolOperation(level, access)).toBe(expected);
  });

  // fails if: a sensitive operation, a write at "Ask for approval" or a write with a person's own account runs
  // without a person's approval
  it.each([
    { level: "read_write", access: "write", accountMode: "shared", expected: true },
    { level: "read_write", access: "sensitive", accountMode: "shared", expected: false },
    { level: "read_write", access: "write", accountMode: "personal", expected: false },
    { level: "ask", access: "write", accountMode: "shared", expected: false },
    { level: "ask", access: "sensitive", accountMode: "shared", expected: false },
    { level: "read_only", access: "write", accountMode: "shared", expected: false },
    { level: "read_only", access: "sensitive", accountMode: "shared", expected: false },
    { level: "read_write", access: "off", accountMode: "shared", expected: false },
  ] as const)("a $access at $level on a $accountMode Tool runs without approval: $expected", (facts) => {
    expect(canRunWithoutApproval(facts)).toBe(facts.expected);
  });
});
