import { describe, expect, it } from "vitest";
import { citeSources, type RetrievedSource } from "./citations.ts";

const source = (ref: string, title: string): RetrievedSource => ({
  ref,
  sourceKind: "notion",
  title,
  sourceUrl: `https://www.notion.so/acme/${ref}`,
  fileId: null,
  snippet: `What ${title} says.`,
  documentId: `page-${ref}`,
  dataSourceId: "0199e5c2-7f3a-7b4c-8d5e-000000000001",
});

const plan = source("k3x", "Launch plan");
const risks = source("p9a", "Risks");
const budget = source("b2c", "Budget");

const citation = (number: number, of: RetrievedSource) => {
  const { ref: _ref, ...rest } = of;
  return { number, ...rest };
};

describe("citeSources", () => {
  // fails if: a mark of a ref the run received does not become citation 1, or the text does not point at its number
  it("a mark of a received ref becomes citation 1 and the text points at it", () => {
    expect(citeSources("We ship on Friday :cite[k3x].", [plan, risks])).toEqual({
      text: "We ship on Friday :cite[1].",
      citations: [citation(1, plan)],
      dropped: 0,
    });
  });

  // fails if: citations are numbered by the order the run received them instead of the order they appear
  it("citations are numbered in the order of their first mark", () => {
    expect(citeSources("Risks :cite[p9a]. Plan :cite[k3x].", [plan, risks])).toEqual({
      text: "Risks :cite[1]. Plan :cite[2].",
      citations: [citation(1, risks), citation(2, plan)],
      dropped: 0,
    });
  });

  // fails if: two marks of the same ref become two citations, or the second points at another number
  it("two marks of the same ref are one citation with the same number", () => {
    expect(citeSources("Friday :cite[k3x]. Again, Friday :cite[k3x].", [plan])).toEqual({
      text: "Friday :cite[1]. Again, Friday :cite[1].",
      citations: [citation(1, plan)],
      dropped: 0,
    });
  });

  // fails if: a mark with several refs keeps only the first, or does not number each
  it("a mark with several refs cites each of them", () => {
    expect(citeSources("Friday :cite[k3x, p9a].", [plan, risks])).toEqual({
      text: "Friday :cite[1,2].",
      citations: [citation(1, plan), citation(2, risks)],
      dropped: 0,
    });
  });

  // fails if: a mark of a ref the run never received becomes a citation, or stays in the text
  it("a mark of a ref the run did not receive is no citation and leaves the text", () => {
    expect(citeSources("Friday :cite[zz9]. Plan :cite[k3x].", [plan])).toEqual({
      text: "Friday. Plan :cite[1].",
      citations: [citation(1, plan)],
      dropped: 1,
    });
  });

  // fails if: an unknown ref beside a known one takes a number, or drops the known one with it
  it("of a mark with a known and an unknown ref, only the known one stays", () => {
    expect(citeSources("Friday :cite[zz9,b2c].", [budget])).toEqual({
      text: "Friday :cite[1].",
      citations: [citation(1, budget)],
      dropped: 1,
    });
  });

  // fails if: a text with no marks changes, or gets citations
  it("a text without marks stays as it is, with no citations", () => {
    expect(citeSources("We ship on Friday.", [plan])).toEqual({
      text: "We ship on Friday.",
      citations: [],
      dropped: 0,
    });
  });
});
