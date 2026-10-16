import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { Scene } from "./scene.tsx";

// fails if: the scene loses the wordmark as the page heading, or the brand line of the Branding file
it("shows the Agora wordmark as the page heading and the brand line", () => {
  render(<Scene />);

  expect(screen.getByRole("heading", { level: 1, name: "Agora" })).toBeVisible();
  expect(screen.getByText("Great work. Shared intelligence.")).toBeVisible();
  expect(screen.getByText("People and agents, working together.")).toBeVisible();
});

// fails if: the painting comes from another origin, which the CSP of the image refuses (img-src 'self')
it("takes the painting from a file of the app, on the page's own origin", () => {
  const { container } = render(<Scene />);

  const painting = container.querySelector("img");
  expect(painting).toHaveAttribute("alt", "");
  expect(painting?.getAttribute("src")).toMatch(/^\/.*agora-landscape\.webp$/);
});
