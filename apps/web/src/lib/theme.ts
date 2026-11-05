import { useSyncExternalStore } from "react";

type ThemePreference = "light" | "dark" | "system";

const key = "agora:theme";
const changed = "agora:theme-change";
const systemQuery = "(prefers-color-scheme: dark)";

function preference(value: string | null | undefined): ThemePreference {
  return value === "light" || value === "dark" ? value : "system";
}

function storedPreference(): ThemePreference {
  try {
    return preference(localStorage.getItem(key));
  } catch {
    return "system";
  }
}

function snapshot(): ThemePreference {
  return document.documentElement.dataset.themePreference === undefined
    ? storedPreference()
    : preference(document.documentElement.dataset.themePreference);
}

function apply(value: ThemePreference) {
  const root = document.documentElement;
  const dark = value === "dark" || (value === "system" && window.matchMedia(systemQuery).matches);
  root.dataset.themePreference = value;
  root.dataset.theme = dark ? "dark" : "light";
  root.style.colorScheme = dark ? "dark" : "light";
}

function subscribe(onChange: () => void) {
  const media = window.matchMedia(systemQuery);
  const sync = () => {
    apply(snapshot());
    onChange();
  };
  const storage = (event: StorageEvent) => {
    if (event.storageArea !== localStorage || (event.key !== null && event.key !== key)) return;
    apply(storedPreference());
    onChange();
  };
  media.addEventListener("change", sync);
  window.addEventListener("storage", storage);
  window.addEventListener(changed, sync);
  sync();
  return () => {
    media.removeEventListener("change", sync);
    window.removeEventListener("storage", storage);
    window.removeEventListener(changed, sync);
  };
}

function publish(value: ThemePreference) {
  apply(value);
  window.dispatchEvent(new Event(changed));
}

function chooseTheme(value: string) {
  const next = preference(value);
  try {
    localStorage.setItem(key, next);
    publish(next);
  } catch {
    // A blocked browser store keeps the choice in this document for the current visit.
    publish(next);
  }
}

/** ADR-0095: the document script sets the first frame; subscribers keep it current, including outside Work. */
export function useTheme() {
  return { theme: useSyncExternalStore(subscribe, snapshot), chooseTheme };
}
