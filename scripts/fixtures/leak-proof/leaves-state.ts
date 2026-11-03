import { expect, it, vi } from "vitest";

/** A test file that finds the process clean and leaves it dirty: whichever of them runs second sees what the first left. */
export function findsCleanLeavesDirty(): void {
  it("finds the process as no test file left it", () => {
    expect(process.env.LEFT_BY_A_FILE).toBeUndefined();
    expect(vi.isFakeTimers()).toBe(false);
    expect("leftByAFile" in globalThis).toBe(false);
    expect(Reflect.get(globalThis.fetch, "leftByAFile")).toBeUndefined();
  });

  it("leaves a variable, a fake clock, a global and a replaced fetch behind", () => {
    process.env.LEFT_BY_A_FILE = "yes";
    vi.useFakeTimers();
    Object.assign(globalThis, { leftByAFile: true });
    globalThis.fetch = Object.assign(async () => new Response(), { leftByAFile: true });
  });
}
