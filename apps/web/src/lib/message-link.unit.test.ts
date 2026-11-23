import { describe, expect, it } from "vitest";
import { hasLinkedSeq, linkedSeqOf, messageLink } from "./message-link.ts";

describe("message links (#1233)", () => {
  it("is the full address of the Room with the message's seq", () => {
    expect(messageLink("room_01", 42, "https://app.example")).toBe("https://app.example/rooms/room_01?message=42");
  });

  it("reads the seq a Room's address opens at, and nothing without one", () => {
    expect(linkedSeqOf("?message=42")).toBe(42);
    expect(linkedSeqOf("?panel=settings&message=7")).toBe(7);
    expect(linkedSeqOf("")).toBeUndefined();
    expect(linkedSeqOf("?panel=settings")).toBeUndefined();
  });

  it("reads anything that is not a seq as one no Room has", () => {
    for (const search of ["?message=", "?message=0", "?message=-3", "?message=abc", "?message=1.5", "?message=01"]) {
      expect(linkedSeqOf(search)).toBe(0);
      expect(hasLinkedSeq(linkedSeqOf(search) ?? 0, 10)).toBe(false);
    }
  });

  it("has only the seqs of the Room's log", () => {
    expect(hasLinkedSeq(1, 10)).toBe(true);
    expect(hasLinkedSeq(10, 10)).toBe(true);
    expect(hasLinkedSeq(11, 10)).toBe(false);
  });
});
