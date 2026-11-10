import { createHash } from "node:crypto";

// ADR-0110: the gates on the text of an item, in TypeScript and without a model: the exact dedupe's hash, the lexical
// similarity that offers "Replace it?", and the filter that keeps documents, cards, keys and passwords out.

/** Lower case, no accents, punctuation out, spaces collapsed. */
function normalized(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** The hash of the normalized statement, which the database's unique index compares (ADR-0110). */
export function statementHash(statement: string): string {
  return createHash("sha256").update(normalized(statement)).digest("hex");
}

export const MEMORY_SIMILAR_FROM = 0.6;

const wordsOf = (text: string) => new Set(normalized(text).split(" ").filter(Boolean));

/** Jaccard over the normalized words: 1 for the same words, 0 for none in common. */
export function similarity(a: string, b: string): number {
  const left = wordsOf(a);
  const right = wordsOf(b);
  const shared = [...left].filter((word) => right.has(word)).length;
  const union = left.size + right.size - shared;
  return union === 0 ? 0 : shared / union;
}

/** A card number passes Luhn's check; a run of 13 to 19 digits that does not is some other number. */
function passesLuhn(digits: string): boolean {
  let sum = 0;
  for (let at = 0; at < digits.length; at++) {
    let digit = Number(digits[digits.length - 1 - at]);
    if (at % 2 === 1) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  return sum % 10 === 0;
}

// A CPF only as it is written with its dots and dash: a bare run of 11 digits is as likely a phone number.
const CPF = /\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/;
const CARD = /\b(?:\d[ -]?){12,18}\d\b/g;
const PASSWORD = /\b(?:password|passwd|pwd|senha|secret)\s*[:=]/i;
// Keys and tokens by the prefixes of the usual providers, a JWT, and a private key. Not any long run of letters and
// digits: a UUID or a branch name is not a secret.
const KEY =
  /\b(?:sk|pk|rk)[-_](?:live|test)?[-_]?[A-Za-z0-9]{16,}|\b(?:ghp|gho|ghs|github_pat|xox[abp])_?-?[A-Za-z0-9_]{20,}|\bAKIA[0-9A-Z]{16}\b|\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/;

/** A document number, a card, a key or a password: memory never keeps them (ADR-0110, `sensitive`). */
export function looksSensitive(text: string): boolean {
  if (CPF.test(text) || PASSWORD.test(text) || KEY.test(text)) return true;
  return [...text.matchAll(CARD)].some((match) => passesLuhn(match[0].replace(/\D/g, "")));
}
