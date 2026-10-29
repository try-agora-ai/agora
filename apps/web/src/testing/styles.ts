import { afterEach } from "vitest";
import css from "@/index.css?inline";

// Use the app's compiled CSS: a copied accessibility rule would keep passing after the real rule broke.
const style = document.createElement("style");
export function applyAppStyles() {
  style.textContent = css;
  document.head.append(style);
  // jsdom parses @layer but does not apply its rules in getComputedStyle. Keep the real declarations and selectors,
  // unwrapping only layers; conditional rules such as @media remain conditional. These tests do not compare layers.
  if (!style.sheet) throw new Error("The application stylesheet did not load.");
  style.textContent = withoutLayers(style.sheet.cssRules);
}
afterEach(() => style.remove());

function withoutLayers(rules: CSSRuleList): string {
  return Array.from(rules, (rule) =>
    rule instanceof CSSLayerBlockRule ? withoutLayers(rule.cssRules) : rule.cssText,
  ).join("\n");
}
