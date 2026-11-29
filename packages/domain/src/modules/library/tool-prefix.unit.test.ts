import { describe, expect, it } from "vitest";
import { freeToolPrefix, suggestToolPrefix } from "./tool-prefix.ts";

const custom = "https://mcp.example.test/mcp";

describe("suggestToolPrefix", () => {
  // fails if: a suggestion drops the service or the account, keeps characters a provider refuses, or passes 24
  it.each([
    [
      "the organisation of an address",
      { name: "Linear", serverUrl: custom, accountName: "bot@acme.com" },
      "linear_acme",
    ],
    [
      "the local part of a mail service's address",
      { name: "Linear", serverUrl: custom, accountName: "Ana.Lima@gmail.com" },
      "linear_ana_lima",
    ],
    ["an account in words", { name: "Linear", serverUrl: custom, accountName: "Parygon Team" }, "linear_parygon_team"],
    [
      "the catalog's id of a known server, whatever its name",
      { name: "Our tracker", serverUrl: "https://mcp.linear.app/mcp/", accountName: "ops@globex.io" },
      "linear_globex",
    ],
    [
      "only the service for an OAuth Tool, named by its own name",
      { name: "Linear", serverUrl: "https://mcp.linear.app/mcp", accountName: "Linear" },
      "linear",
    ],
    [
      "a long name cut to its first 12 characters",
      { name: `Linear ${"x".repeat(73)}`, serverUrl: custom, accountName: "bot@acme.com" },
      "linear_xxxxx_acme",
    ],
    [
      "no more than 24 characters, never ending in _",
      { name: "Notion", serverUrl: custom, accountName: "Customer success operations" },
      "notion_customer_success",
    ],
    ["accents without their marks", { name: "Agenda São Paulo", serverUrl: custom, accountName: "" }, "agenda_sao_p"],
    ["tool for a name without letters", { name: "!!!", serverUrl: custom, accountName: "" }, "tool"],
  ])("suggests %s", (_case, tool, prefix) => {
    expect(suggestToolPrefix(tool)).toBe(prefix);
  });
});

describe("freeToolPrefix", () => {
  // fails if: a prefix taken by an active Tool is given again, or a number pushes it past 24
  it.each([
    ["the prefix asked for when it is free", "linear_acme", [], "linear_acme"],
    ["the next number when it is taken", "linear_acme", ["linear_acme", "linear_acme_2"], "linear_acme_3"],
    [
      "a cut that leaves room for the number",
      "notion_customer_success",
      ["notion_customer_success"],
      "notion_customer_succes_2",
    ],
  ])("gives %s", (_case, wanted, taken, prefix) => {
    expect(freeToolPrefix(wanted, new Set(taken))).toBe(prefix);
  });
});
