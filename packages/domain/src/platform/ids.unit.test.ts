import { expect, it } from "vitest";
import { nameBasedUuid, uuidv7 } from "./ids.ts";

// fails if: the id is not a UUID version 7 with the RFC 9562 variant
it("is a lowercase UUID version 7", () => {
  expect(uuidv7(new Date("2026-10-15T12:00:00.000Z"))).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
});

// fails if: the first 48 bits are not the creation time in milliseconds, so ids stop sorting by time
it("starts with the creation time in milliseconds", () => {
  // 2026-10-15T12:00:00.000Z is 1_792_065_600_000 ms = 0x01a1_3f6e_fa00
  expect(uuidv7(new Date("2026-10-15T12:00:00.000Z")).slice(0, 13)).toBe("01a13f6e-fa00");
});

// fails if: ids created later sort before earlier ones as text
it("sorts by creation time as text", () => {
  const earlier = uuidv7(new Date("2026-10-15T12:00:00.000Z"));
  const later = uuidv7(new Date("2026-10-15T12:00:00.001Z"));
  expect(earlier < later).toBe(true);
});

// fails if: two ids created in the same millisecond collide
it("1000 ids created in the same millisecond are all different", () => {
  const at = new Date("2026-10-15T12:00:00.000Z");
  expect(new Set(Array.from({ length: 1000 }, () => uuidv7(at))).size).toBe(1000);
});

// fails if: the same name gives different ids, so a retried change writes a second event
it("a name-based id is the same for the same name and differs for another", () => {
  expect(nameBasedUuid("run:0199:working")).toBe(nameBasedUuid("run:0199:working"));
  expect(nameBasedUuid("run:0199:working")).not.toBe(nameBasedUuid("run:0199:done"));
});

// fails if: the name-based id is not a UUID the database accepts, or claims to be another version
it("a name-based id is a UUID version 8 with the RFC 9562 variant", () => {
  expect(nameBasedUuid("run:0199:working")).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
});
