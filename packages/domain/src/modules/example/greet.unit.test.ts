import { expect, it } from "vitest";
import { greet } from "./greet.ts";

// fails if: the greeting loses the name or takes its time from anywhere but the clock
it("greets by name, served at the clock's time", () => {
  const clock = { now: () => new Date("2026-03-04T05:06:07.000Z") };

  expect(greet({ clock }, { name: "Ada" })).toEqual({
    message: "Hello, Ada!",
    servedAt: new Date("2026-03-04T05:06:07.000Z"),
  });
});
