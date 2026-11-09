import { describe, expect, it } from "vitest";
import { looksSensitive, similarity, statementHash } from "./statement.ts";

describe("statementHash", () => {
  // fails if: case, accents, spacing or punctuation make the same statement two items (the exact dedupe of ADR-0110)
  it("is the same for statements that differ only in case, accents, spaces and punctuation", () => {
    expect(statementHash("Lançamento em 10 de janeiro!")).toBe(statementHash("  lancamento   em 10 de JANEIRO "));
  });

  // fails if: two different statements share a hash and the second is refused as a duplicate
  it("differs for different statements", () => {
    expect(statementHash("Launch on 10 January")).not.toBe(statementHash("Launch on 11 January"));
  });
});

describe("similarity", () => {
  // fails if: the lexical similarity is not Jaccard over normalized words
  it.each([
    { a: "We launch on 10 January", b: "we launch on 10 january", expected: 1 },
    { a: "We launch on 10 January", b: "We launch on 11 January", expected: 4 / 6 },
    { a: "Budget approved", b: "Hiring paused", expected: 0 },
  ])("$a ~ $b = $expected", ({ a, b, expected }) => {
    expect(similarity(a, b)).toBeCloseTo(expected, 5);
  });
});

describe("looksSensitive", () => {
  // fails if: memory keeps a document number, a card, a key or a password (ADR-0110)
  it.each([
    "Ana's CPF is 123.456.789-09 for the contract",
    "Pay with card 4111 1111 1111 1111 next week",
    // Fake keys are built at run time, so the secret scan never meets a key-shaped literal.
    `Use the key ${["sk", "live", "abcdefghijklmnopqrstuvwx12"].join("-")} in staging`,
    "The staging password: hunter2hunter2",
    `Token ${["ghp", "abcdefghijklmnopqrstuvwxyz0123456789"].join("_")} for CI`,
    `Session ${["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxMjM0NTY3ODkwIn0", "abcdefghijklmnop"].join(".")} expires`,
  ])("refuses %s", (text) => {
    expect(looksSensitive(text)).toBe(true);
  });

  // fails if: an ordinary decision with numbers is taken for sensitive
  it.each([
    "We launch on 10 January 2027 with 3 customers",
    "The budget is 120000 for Q1 and Q2",
    "Order 1234 5678 ships Monday",
    "Ship the record 0190c6c4-5a2b-7c3d-8e9f-0123456789ab first",
    "Call Bea at 11987654321 about the launch",
    "Merge feature-payment-retry-backoff-v2 before the release",
  ])("keeps %s", (text) => {
    expect(looksSensitive(text)).toBe(false);
  });
});
