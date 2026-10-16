/**
 * "Ada Lovelace" → "AL", and a one-word name its first two letters ("Acme" → "AC", as the design draws the
 * workspace): what an avatar shows while there is no photo.
 */
export function initialsOf(name: string) {
  const words = name.split(/\s+/).filter(Boolean);
  const letters = words.length === 1 ? [...(words[0] ?? "")].slice(0, 2) : words.slice(0, 2).map((word) => word[0]);
  return letters.join("").toUpperCase();
}
