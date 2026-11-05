// ADR-0095: a blocking, same-origin script runs before the stylesheet and React, under script-src 'self'.
(() => {
  let preference = "system";
  try {
    const stored = localStorage.getItem("agora:theme");
    if (stored === "light" || stored === "dark") preference = stored;
  } catch {
    // The system default also works when browser storage is unavailable.
    preference = "system";
  }
  const dark = preference === "dark" || (preference === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  const root = document.documentElement;
  root.dataset.themePreference = preference;
  root.dataset.theme = dark ? "dark" : "light";
  root.style.colorScheme = dark ? "dark" : "light";
})();
