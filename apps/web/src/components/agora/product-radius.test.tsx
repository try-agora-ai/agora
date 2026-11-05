import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { Button } from "@/components/ui/button";
import { applyAppStyles } from "@/testing/styles.ts";

// fails if: product controls retain a fixed corner instead of following the rounder product tokens (#853).
it("everyday actions use the product radius and the composer has its larger token", () => {
  applyAppStyles();
  render(<Button>Continue working</Button>);
  const tokens = getComputedStyle(document.documentElement);
  expect(tokens.getPropertyValue("--radius").trim()).toBe("1rem");
  expect(tokens.getPropertyValue("--composer-radius").trim()).toBe("24px");
  expect(getComputedStyle(screen.getByRole("button", { name: "Continue working" })).borderRadius).toBe("var(--radius)");
});
