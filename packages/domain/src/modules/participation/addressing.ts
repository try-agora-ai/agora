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
export function callsByName(text: string, name: string, { exact = false } = {}): boolean {
  const target = words(name);
  if (target.length === 0) return false;
  // #1328: a possessive is about someone, not to them ("Lumi's dashboard saved me"): it is not read as a name.
  const all = words(text.replace(/\p{L}+['’]s\b/gu, " "));
  let start = 0;
  while (start < all.length && GREETINGS.has(all[start] ?? "")) start += 1;
  // #1328: a name opening a statement that reports on the agent ("Atlas said…", "o Atlas disse…") is about it.
  const reports = REPORTING.has(all[start + target.length] ?? "") && !isQuestion(text);
  if (!reports && sameWords(all.slice(start, start + target.length), target, exact)) return true;
  if (all.length >= target.length && sameWords(all.slice(-target.length), target, exact)) return true;
  return text
    .split(",")
    .slice(0, -1)
    .some((part) => {
      const before = words(part);
      return before.length >= target.length && sameWords(before.slice(-target.length), target, exact);
    });
}

/**
 * #1328: words that, right after a name opening a line that asks nothing, make it a report about someone rather than a
 * call to them: "Atlas said the campaign goes out Friday", "Atlas disse que…".
 */
const REPORTING = new Set([
  "said",
  "says",
  "told",
  "mentioned",
  "thinks",
  "thought",
  "wrote",
  "sent",
  "is",
  "was",
  "has",
  "had",
  "did",
  "does",
  "will",
  "already",
  "also",
  "disse",
  "falou",
  "comentou",
  "mandou",
  "escreveu",
  "respondeu",
  "lembrou",
  "achou",
  "acha",
  "esta",
  "estava",
  "foi",
  "tinha",
  "ja",
  "tambem",
]);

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
  if (text.trim().endsWith("?")) return true;
  const start = words(text).slice(0, 2).join(" ");
  return QUESTION_STARTS.some((opening) => start === opening || start.startsWith(`${opening} `));
}

const GREETING_STARTS = [
  "oi",
  "ola",
  "ei",
  "e ai",
  "salve",
  "bom dia",
  "boa tarde",
  "boa noite",
  "hey",
  "hi",
  "hello",
  "good morning",
  "good afternoon",
  "good evening",
];

/** #1307: whether the line opens with a greeting; the caller has already ruled out one addressed to someone. */
function isGreeting(text: string): boolean {
  const start = words(text).slice(0, 2).join(" ");
  return GREETING_STARTS.some((opening) => start === opening || start.startsWith(`${opening} `));
}

/** Words that put a question to everyone present, not to one person: "does anyone…", "alguém sabe…", "vocês…". */
const TO_THE_GROUP = new Set([
  "anyone",
  "anybody",
  "someone",
  "somebody",
  "everyone",
  "everybody",
  "guys",
  "folks",
  "alguem",
  "voces",
  "pessoal",
  "galera",
  "gente",
]);

/** Words that call on everyone at a question's end, after a comma: "…, guys?", "…, pessoal?". */
const VOCATIVES = new Set(["guys", "folks", "everyone", "everybody", "all", "pessoal", "galera", "gente", "voces"]);

/** Words that may open a question before its subject: "does anyone…", "can someone…". */
const AUXILIARIES = new Set(["does", "do", "is", "are", "can", "could", "will", "would", "has", "have", "did"]);

/**
 * #1307: whether the line is a question plainly put to everyone present, not one a "you" may aim at one person. The
 * group word must be its subject ("anyone know…", "does anyone…", "alguém sabe…") or call on the group at its end
 * ("…, guys?"); one elsewhere is an object ("did you tell anyone?") and leaves the question to the judge.
 */
export function isGroupQuestion(text: string): boolean {
  if (!isQuestion(text)) return false;
  const all = words(text);
  const [first = "", second = ""] = all;
  return TO_THE_GROUP.has(first) || (AUXILIARIES.has(first) && TO_THE_GROUP.has(second)) || calledAtEnd(text);
}

/** Whether the question ends calling on everyone, set apart by a comma ("…, guys?"), not with an object ("tell anyone?"). */
function calledAtEnd(text: string): boolean {
  const comma = text.lastIndexOf(",");
  if (comma < 0) return false;
  const after = words(text.slice(comma + 1));
  return after.length > 0 && after.length <= 2 && VOCATIVES.has(after.at(-1) ?? "");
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

/** #1328: words of a check that someone hears or is there, in a call: "alguém me ouve?", "can you hear me?". */
const PRESENCE_CHECK = [
  /\b(me|nos|a gente) (ouv|escut)\w*/,
  /\b(ouv|escut)\w* (me|a gente|bem)\b/,
  /\b(hear|hearing) (me|us)\b/,
  /\b(anyone|anybody|someone|somebody) (there|here|around)\b/,
];

/** #1328: whether the line checks that someone hears the speaker or is there; in a call an agent answers it. */
export function isPresenceCheck(text: string): boolean {
  const plain = words(text).join(" ");
  return PRESENCE_CHECK.some((pattern) => pattern.test(plain));
}

/** #1328: whether the line is only a greeting ("oi gente, bom dia"), not one that opens a request ("hey Nina, can you…"). */
export function isOnlyGreeting(text: string): boolean {
  return isGreeting(text) && words(text).length <= 5 && !isQuestion(text);
}

/** #1328: words that ask several agents at once: "cada um", "each of you", "both", "os dois". */
const SEVERAL = [
  /\bcada (um|uma)\b/,
  /\b(todos|todas) (voces|os agents)\b/,
  /\b(voces dois|voces duas|os dois|as duas|ambos|ambas)\b/,
  /\b(each of you|each one of you|all of you|both of you|you both|you two|every agent|all the agents|all agents)\b/,
];

/** #1328: whether the line asks more than one agent to answer; without it, a line no name called gets one answer. */
export function asksSeveral(text: string): boolean {
  const plain = words(text).join(" ");
  return SEVERAL.some((pattern) => pattern.test(plain));
}

/** #1328: whether the line names the group anywhere ("será que alguém…", "does anyone…"): it may be the people's. */
export function namesTheGroup(text: string): boolean {
  return words(text).some((word) => TO_THE_GROUP.has(word));
}
