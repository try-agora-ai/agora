import { describe, expect, it } from "vitest";
import { firstValueOf, isActivated } from "./activation.ts";

// #1414 (ADR-0174): the first value and "activated", decided from the Runs people asked for that were answered.

const CREATED = new Date("2027-03-01T10:00:00.000Z");
const at = (iso: string) => new Date(iso);
const ada = "user-ada";
const bea = "user-bea";

/** An answered Run asked by `requestedBy` at `iso`. */
const run = (iso: string, requestedBy = ada) => ({ requestedAt: at(iso), answeredAt: at(iso), requestedBy });

const fiveOverTwoDays = [
  run("2027-03-01T10:05:00.000Z"),
  run("2027-03-01T11:00:00.000Z"),
  run("2027-03-01T12:00:00.000Z"),
  run("2027-03-02T09:00:00.000Z"),
  run("2027-03-02T09:30:00.000Z"),
];

describe("isActivated", () => {
  // fails if: a rule of the definition is dropped (count, days, the 7-day window, the second person or the source)
  it.each([
    { case: "5 Runs over 2 days with a source", runs: fiveOverTwoDays, source: true, expected: true },
    { case: "5 Runs over 2 days, alone and without a source", runs: fiveOverTwoDays, source: false, expected: false },
    {
      case: "5 Runs over 2 days with a second person",
      runs: [...fiveOverTwoDays.slice(0, 4), run("2027-03-02T09:30:00.000Z", bea)],
      source: false,
      expected: true,
    },
    { case: "4 Runs over 2 days with a source", runs: fiveOverTwoDays.slice(1), source: true, expected: false },
    {
      case: "5 Runs on one UTC day with a source",
      runs: fiveOverTwoDays.map((r, i) => run(`2027-03-01T1${i}:30:00.000Z`, r.requestedBy)),
      source: true,
      expected: false,
    },
    {
      case: "the fifth Run asked after the first 7 days",
      runs: [...fiveOverTwoDays.slice(0, 4), run("2027-03-08T10:00:00.000Z")],
      source: true,
      expected: false,
    },
    {
      case: "the fifth Run asked in the last minute of the 7 days",
      runs: [...fiveOverTwoDays.slice(0, 4), run("2027-03-08T09:59:00.000Z")],
      source: true,
      expected: true,
    },
    {
      case: "a second person whose Run was asked after the 7 days",
      runs: [...fiveOverTwoDays, run("2027-03-09T09:00:00.000Z", bea)],
      source: false,
      expected: false,
    },
  ])("$case: $expected", ({ runs, source, expected }) => {
    expect(isActivated({ createdAt: CREATED, runs, hasSource: source })).toBe(expected);
  });
});

describe("firstValueOf", () => {
  // fails if: the first value is not the earliest answer, or its time is not counted from the workspace's creation
  it("is the earliest answer, in seconds since the workspace was created", () => {
    const runs = [
      { requestedAt: at("2027-03-01T10:20:00.000Z"), answeredAt: at("2027-03-01T10:21:00.000Z"), requestedBy: bea },
      { requestedAt: at("2027-03-01T10:05:00.000Z"), answeredAt: at("2027-03-01T10:07:30.000Z"), requestedBy: ada },
    ];

    expect(firstValueOf({ createdAt: CREATED, runs })).toEqual({ seconds: 450 });
  });

  // fails if: a workspace without an answered Run gets a first value
  it("is none without an answered Run", () => {
    expect(firstValueOf({ createdAt: CREATED, runs: [] })).toBeNull();
  });
});
