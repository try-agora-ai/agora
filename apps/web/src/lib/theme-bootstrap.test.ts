import { runInNewContext } from "node:vm";
import { afterEach, expect, it } from "vitest";
import html from "../../index.html?raw";
import script from "../../public/theme.js?raw";

afterEach(() => {
  delete document.documentElement.dataset.theme;
  document.documentElement.style.removeProperty("color-scheme");
  delete document.documentElement.dataset.themePreference;
});

// fails if: the first frame waits for React, a module or deferred script and can paint the wrong theme.
it("loads a blocking same-origin theme script in the head before any stylesheet or app module", () => {
  const page = new DOMParser().parseFromString(html, "text/html");
  const script = page.head.querySelector("script");
  expect(script?.getAttribute("src")).toBe("/theme.js");
  expect(script?.hasAttribute("defer")).toBe(false);
  expect(script?.hasAttribute("async")).toBe(false);
  expect(script?.hasAttribute("type")).toBe(false);
  expect(page.head.querySelector("link[rel=stylesheet], script")).toBe(script);
});

// fails if: the pre-paint script disagrees with the saved choice, the system default or unavailable storage.
it.each([
  ["light", true, false, "light"],
  ["dark", false, true, "dark"],
  ["system", true, true, "system"],
  [null, false, false, "system"],
  ["invalid", true, true, "system"],
  ["blocked", true, true, "system"],
])("applies %s with system dark=%s before rendering", (stored, systemDark, dark, selected) => {
  runInNewContext(script, {
    document,
    localStorage: {
      getItem: () => {
        if (stored === "blocked") throw new Error("Storage is blocked");
        return stored;
      },
    },
    matchMedia: () => ({ matches: systemDark }),
  });
  expect(document.documentElement).toHaveAttribute("data-theme", dark ? "dark" : "light");
  expect(document.documentElement.style.colorScheme).toBe(dark ? "dark" : "light");
  expect(document.documentElement.dataset.themePreference).toBe(selected);
});
