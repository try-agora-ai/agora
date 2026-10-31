import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { applyAppStyles } from "@/testing/styles.ts";
import { Mention } from "./mention.tsx";

// pen.dev: Conversation / Mention in design/spike-pen/agora.lib.pen; each test is one of its variants.

// fails if: in a message, an agent's mention loses its mention kind or its own tint (#728), or a badge breaks the
// sentence (#482)
it("Kind=Agent, Place=Message identifies the mention in the agent mention's tint, without a badge", () => {
  applyAppStyles();
  render(
    <Mention kind="agent" place="message">
      @Atlas
    </Mention>,
  );

  const mention = screen.getByText("@Atlas");
  expect(mention).toHaveAttribute("data-mention", "agent");
  expect(getComputedStyle(mention).backgroundColor).toBe("var(--agent-mention)");
  expect(getComputedStyle(mention).color).toBe("var(--agent-mention-foreground)");
  expect(getComputedStyle(mention).fontWeight).toBe("var(--font-weight-medium)");
  expect(getComputedStyle(mention).borderRadius).toBe("calc(var(--radius) * 0.6)");
  expect(screen.queryByText("Agent")).toBeNull();
});

// fails if: in a message, a person's mention loses its mention kind or the accent, or gets the Agent badge
it("Kind=Person, Place=Message identifies the mention in the accent, without a badge", () => {
  applyAppStyles();
  render(
    <Mention kind="person" place="message">
      @Ana Souza
    </Mention>,
  );

  const mention = screen.getByText("@Ana Souza");
  expect(mention).toHaveAttribute("data-mention", "user");
  expect(getComputedStyle(mention).backgroundColor).toBe("var(--accent)");
  expect(getComputedStyle(mention).color).toBe("var(--accent-foreground)");
  expect(screen.queryByText("Agent")).toBeNull();
});

// fails if: the draft mention duplicates the textarea's visible text, is rendered as a message mention or gets a badge
it("Place=Composer identifies a draft mention without a badge", () => {
  applyAppStyles();
  render(
    <Mention kind="agent" place="composer">
      @Atlas
    </Mention>,
  );

  expect(screen.getByText("@Atlas")).toHaveAttribute("data-draft-mention", "agent");
  expect(screen.getByText("@Atlas")).not.toHaveAttribute("data-mention");
  expect(getComputedStyle(screen.getByText("@Atlas")).color).toBe("rgba(0, 0, 0, 0)");
  expect(screen.queryByText("Agent")).toBeNull();
});

/** The value of a token of the app's :root, as the library gives it. */
const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim();

/** WCAG's contrast ratio between two #rrggbb colors. */
function contrast(one: string, other: string) {
  const luminance = (hex: string) => {
    const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => {
      const channel = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
      return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [light, dark] = [luminance(one), luminance(other)].sort((a, b) => b - a);
  return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
}

// fails if: an agent's mention and a person's look the same in a message, or either one's text falls below AA (#728)
it("an agent's mention and a person's differ in color, each with text at AA contrast on its highlight", () => {
  applyAppStyles();

  const agent = { background: token("agent-mention"), text: token("agent-mention-foreground") };
  const person = { background: token("accent"), text: token("accent-foreground") };

  expect(agent.background).toMatch(/^#[0-9a-f]{6}$/);
  expect(agent.background).not.toBe(person.background);
  expect(agent.text).not.toBe(person.text);
  expect(contrast(agent.background, agent.text)).toBeGreaterThanOrEqual(4.5);
  expect(contrast(person.background, person.text)).toBeGreaterThanOrEqual(4.5);
});
