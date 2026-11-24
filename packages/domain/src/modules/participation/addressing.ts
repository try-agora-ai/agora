// #1045: telling, from a line's text, whether it calls an agent by name or asks it to be quiet. Call transcripts come
// from live captions, so the name may lose its accent, gain a letter or sit between punctuation ("Átlas,", "atlass?").
// Only the start, the end, or a name followed by a comma count as calling: a name in the middle of a sentence is
// usually about the agent, not to it ("o Atlas disse ontem…").

const GREETINGS = new Set(["oi", "ola", "ei", "e ai", "ok", "hey", "hi", "hello", "okay", "so", "entao", "bom"]);

const QUIET = [
  /\bfi(ca|que) (quiet|calad)[oa]\b/,
  /\b(silencio|para de falar|pare de falar|nao fala mais|deixa a gente conversar)\b/,
  /\b(be quiet|stop talking|stay quiet|keep quiet|mute yourself|hush)\b/,
];

/** Lowercase, without accents, with every run of punctuation as one space. */
function words(text: string): string[] {
  return text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 0);
}

function sameName(word: string, name: string, exact = false): boolean {
  if (word === name) return true;
  if (exact) return false;
  // Captions misspell by one letter; short names would then match ordinary words, so only names of 5 letters or more.
  return name.length >= 5 && Math.abs(word.length - name.length) <= 1 && editDistance(word, name) <= 1;
}

/** Whether `found`, a run of words of the line, is the agent's name, word by word. */
function sameWords(found: string[], target: string[], exact = false): boolean {
  return found.length === target.length && target.every((word, i) => sameName(found[i] ?? "", word, exact));
}

/** Whether the line calls the agent named `name`; `exact` (#1307) takes no caption error, only accents and case. */
export function callsByName(text: string, name: string, { exact = false, loose = false } = {}): boolean {
  const target = words(name);
  if (target.length === 0) return false;
  // #1328: a possessive is about someone, not to them ("Lumi's dashboard saved me"): it is not read as a name.
  const plain = text.replace(/\p{L}+['’]s\b/gu, " ");
  const all = words(plain);
  let start = 0;
  while (start < all.length && GREETINGS.has(all[start] ?? "")) start += 1;
  const atStart = sameWords(all.slice(start, start + target.length), target, exact);
  const atEnd = all.length >= target.length && sameWords(all.slice(-target.length), target, exact);
  // `loose` (a request to be quiet): the name at the start or the end is enough.
  if (loose) return atStart || atEnd;
  // #1328 (ADR-0117): only the plain call. The name after a greeting ("oi Atlas"), or opening a question ("atlas qual
  // foi o valor"); else the name set apart by punctuation ("Atlas, …", "…, Lumi?").
  // A question may open after the name: "atlas qual foi o valor", "Lumi, how many leads?".
  const asks = isQuestion(text) || (atStart && opensQuestion(all.slice(start + target.length)));
  // At the end only set apart by a comma ("…, Lumi?"): "did Bruno ask Atlas?" is about Atlas, not to it.
  if ((atStart && start > 0) || (atStart && asks)) return true;
  // Set apart by a comma, a colon, an exclamation or a dash ("Atlas! …", "Atlas — …"), the part is the name alone, or names joined ("Atlas e
  // Lumi, …"): a part that only ends with it ("did Bruno ask Atlas, …") is a sentence about it.
  const parts = plain.split(/[,:;!—–]|\s-\s/).map((part) => words(part));
  const alone = (part: string[]) =>
    part.length >= target.length &&
    part.length <= target.length + 2 &&
    sameWords(part.slice(-target.length), target, exact);
  const last = parts.at(-1) ?? [];
  if (parts.length > 1 && last.length === target.length && sameWords(last, target, exact)) return true;
  return parts.slice(0, -1).some(alone);
}

/**
 * #1354: whether the agent's name is said anywhere in the line, with the same tolerance for captions as a call. Not a
 * call on its own: in "only when called", a line that says the name goes to the turn judge, which tells a request to
 * the agent ("atlas faz um resumo", captions drop the comma) from a line about it.
 */
export function saysName(text: string, name: string): boolean {
  const target = words(name);
  const all = words(text);
  if (target.length === 0) return false;
  for (let at = 0; at + target.length <= all.length; at += 1) {
    if (sameWords(all.slice(at, at + target.length), target)) return true;
  }
  return false;
}

const QUESTION_STARTS = [
  "qual",
  "quais",
  "quando",
  "quanto",
  "quantos",
  "quantas",
  "quem",
  "como",
  "onde",
  "por que",
  "porque",
  "o que",
  "sera que",
  "alguem",
  "voces sabem",
  "voces lembram",
  "sabe se",
  "anyone know",
  "anyone remember",
  "what",
  "when",
  "who",
  "how",
  "where",
  "why",
  "which",
  "does anyone",
  "is anyone",
  "is anybody",
  "can anyone",
  "can someone",
  "could anyone",
  "could someone",
  "has anyone",
  "do we",
  "did we",
  "is there",
  "are there",
];

/** Whether the line is a question: a question mark, or, since captions often drop it, a question word first. */
export function isQuestion(text: string): boolean {
  return text.trim().endsWith("?") || opensQuestion(words(text));
}

/** Whether these words open with a question word ("qual", "how", "does anyone"…). */
function opensQuestion(all: string[]): boolean {
  const start = all.slice(0, 2).join(" ");
  return QUESTION_STARTS.some((opening) => start === opening || start.startsWith(`${opening} `));
}

/** Whether the line asks to be quiet, in Portuguese or English. */
export function asksToBeQuiet(text: string): boolean {
  const plain = words(text).join(" ");
  return QUIET.some((pattern) => pattern.test(plain));
}

function editDistance(a: string, b: string): number {
  const previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    let diagonal = previous[0] ?? 0;
    previous[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const above = previous[j] ?? 0;
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      previous[j] = Math.min(above + 1, (previous[j - 1] ?? 0) + 1, diagonal + cost);
      diagonal = above;
    }
  }
  return previous[b.length] ?? 0;
}

/** #1328: words that only thank, agree or acknowledge, in Portuguese and English. */
const ACKNOWLEDGEMENTS = new Set([
  "obrigado",
  "obrigada",
  "obg",
  "valeu",
  "vlw",
  "brigado",
  "brigada",
  "ok",
  "okay",
  "okk",
  "beleza",
  "blz",
  "perfeito",
  "perfeita",
  "otimo",
  "otima",
  "show",
  "top",
  "massa",
  "combinado",
  "fechado",
  "entendi",
  "certo",
  "isso",
  "sim",
  "boa",
  "legal",
  "thanks",
  "thank",
  "you",
  "thx",
  "ty",
  "cheers",
  "great",
  "perfect",
  "cool",
  "awesome",
  "nice",
  "got",
  "it",
  "sounds",
  "good",
  "sure",
  "yes",
  "yep",
  "alright",
  "noted",
  "muito",
  "much",
  "so",
  "a",
  "e",
  "and",
  "entao",
  "mesmo",
]);

/**
 * #1328: whether the line only thanks, agrees or acknowledges ("valeu!", "perfect, thank you Atlas", "👍"), counting the
 * names of who is present as part of it. Such a line asks nothing: no agent answers it, called by name or not.
 */
export function isAcknowledgement(text: string, names: string[]): boolean {
  const named = new Set(names.flatMap((name) => words(name)));
  const said = words(text).filter((word) => !named.has(word));
  return said.every((word) => ACKNOWLEDGEMENTS.has(word));
}

/**
 * #1328: the names of `names` said together as the line's opening, joined by "e", "and" or commas ("Atlas e Lumi, …",
 * "lumi and nina i want…"): a call to all of them, where `callsByName` only sees the first.
 */
export function namesJoined(text: string, names: string[]): string[] {
  const all = words(text);
  const byWord = new Map(names.map((name) => [words(name).join(" "), name]));
  const found: string[] = [];
  let at = 0;
  while (at < all.length && GREETINGS.has(all[at] ?? "")) at += 1;
  for (;;) {
    const name = byWord.get(all[at] ?? "");
    if (name === undefined) break;
    found.push(name);
    at += 1;
    if (all[at] === "e" || all[at] === "and") at += 1;
  }
  return found;
}
