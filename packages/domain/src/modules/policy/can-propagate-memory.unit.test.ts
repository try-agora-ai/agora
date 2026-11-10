import { expect, it } from "vitest";
import { canDistributeMemory, canReadDerivedMemory } from "./can-propagate-memory.ts";

// fails if: a destination reader missing from even one transitive source is admitted
it.each([
  { destinationReaders: ["a"], sourceReaders: [["a"], ["a", "b"]], allowed: true },
  { destinationReaders: ["a", "b"], sourceReaders: [["a"], ["a", "b"]], allowed: false },
  { destinationReaders: ["a"], sourceReaders: [["a"], []], allowed: false },
  { destinationReaders: ["a"], sourceReaders: [], allowed: false },
])("distribution is $allowed for $destinationReaders and $sourceReaders", ({ allowed, ...facts }) => {
  expect(canDistributeMemory(facts)).toBe(allowed);
});

// fails if: current source/destination access or current version validity is optional for reads and citations
it.each([
  { destinationReadable: true, sourceReadable: [true, true], valid: true, allowed: true },
  { destinationReadable: false, sourceReadable: [true], valid: true, allowed: false },
  { destinationReadable: true, sourceReadable: [true, false], valid: true, allowed: false },
  { destinationReadable: true, sourceReadable: [], valid: true, allowed: false },
  { destinationReadable: true, sourceReadable: [true], valid: false, allowed: false },
])("reading is $allowed with $sourceReadable", ({ allowed, ...facts }) => {
  expect(canReadDerivedMemory(facts)).toBe(allowed);
});
