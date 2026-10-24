import { getConfig } from "@testing-library/react";
import { expect, it } from "vitest";

// fails if: the screen tests go back to the 1 s default of findBy and waitFor, which a screen of the whole App
// outlasts when the machine is shared (#340)
it("findBy and waitFor wait up to 5 s for the screen", () => {
  expect(getConfig().asyncUtilTimeout).toBe(5_000);
});
