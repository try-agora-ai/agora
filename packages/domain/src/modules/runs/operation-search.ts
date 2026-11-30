// #1404 (ADR-0167): the search of operations, local and without a model: BM25 over what describes each operation, and
// `select:` for the exact names the run's instructions list. Deterministic, so a test pins what it finds.

/** What the search reads of an operation: the name of its action, its description and the JSON Schema of its arguments. */
export type SearchableOperation = { name: string; description: string | null; inputSchema: Record<string, unknown> };

/** A query as the model writes it: `select:<name>,<name>` for exact names, any other text for words. */
export type OperationQuery = { kind: "select"; names: string[] } | { kind: "words"; terms: string[] };

/** The part of a description the search reads, as the start says what the operation does. */
const DESCRIPTION_READ = 1024;
/** How far the search follows the arguments of a schema, and how many it reads: a server's schema is external input. */
const SCHEMA_DEPTH = 4;
const SCHEMA_FIELDS = 200;
/** BM25's usual constants. */
const K1 = 1.2;
const B = 0.75;
/** The name counts twice: it is what the model calls, and what the instructions list. */
const NAME_WEIGHT = 2;

/**
 * Words of `text`: lowercase letters and digits, split at `_`, `-`, spaces and between a lower and an upper letter. A
 * plural `s` is dropped, so "issues" finds `create_issue`: the only stemming, the names of operations being English.
 */
export function termsOf(text: string): string[] {
  return text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((term) => term.length > 0)
    .map((term) => (term.length > 3 && term.endsWith("s") && !term.endsWith("ss") ? term.slice(0, -1) : term));
}

export function parseOperationQuery(query: string): OperationQuery {
  const trimmed = query.trim();
  if (trimmed.toLowerCase().startsWith("select:")) {
    const names = trimmed
      .slice("select:".length)
      .split(",")
      .map((name) => name.trim())
      .filter((name) => name.length > 0);
    return { kind: "select", names: [...new Set(names)] };
  }
  return { kind: "words", terms: termsOf(trimmed) };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The names and descriptions of the arguments of `schema`, following a local `$ref` (`#/$defs/…`, `#/definitions/…`)
 * once each, up to SCHEMA_DEPTH levels and SCHEMA_FIELDS fields.
 */
function schemaText(schema: Record<string, unknown>): string {
  const parts: string[] = [];
  const seen = new Set<string>();
  const resolve = (node: unknown): Record<string, unknown> | undefined => {
    if (!isRecord(node)) return undefined;
    const ref = node.$ref;
    if (typeof ref !== "string") return node;
    const match = /^#\/(\$defs|definitions)\/([^/]+)$/.exec(ref);
    if (!match || seen.has(ref)) return undefined;
    seen.add(ref);
    const defs = schema[match[1] ?? ""];
    return isRecord(defs) ? resolve(defs[match[2] ?? ""]) : undefined;
  };
  const walk = (node: unknown, depth: number) => {
    const resolved = resolve(node);
    if (!resolved || depth > SCHEMA_DEPTH) return;
    // The schema's own description is the operation's, read already; an argument's is read here.
    if (depth > 0 && typeof resolved.description === "string") {
      parts.push(resolved.description.slice(0, DESCRIPTION_READ));
    }
    const properties = resolved.properties;
    if (isRecord(properties)) {
      for (const [name, property] of Object.entries(properties)) {
        if (parts.length >= SCHEMA_FIELDS) return;
        parts.push(name);
        walk(property, depth + 1);
      }
    }
    if (resolved.items !== undefined) walk(resolved.items, depth + 1);
  };
  walk(schema, 0);
  return parts.join(" ");
}

function documentTerms(operation: SearchableOperation): string[] {
  const name = termsOf(operation.name);
  return [
    ...Array.from({ length: NAME_WEIGHT }, () => name).flat(),
    ...termsOf((operation.description ?? "").slice(0, DESCRIPTION_READ)),
    ...termsOf(schemaText(operation.inputSchema)),
  ];
}

/**
 * The operations that match `terms`, the best first, at most `limit`: BM25 over each one's name, the start of its
 * description and its arguments. An operation that shares no term with the query is never returned; a tie keeps the
 * order of `operations`.
 */
export function rankOperations<T extends SearchableOperation>(terms: string[], operations: T[], limit: number): T[] {
  if (terms.length === 0 || operations.length === 0 || limit <= 0) return [];
  const documents = operations.map((operation) => {
    const counts = new Map<string, number>();
    const all = documentTerms(operation);
    for (const term of all) counts.set(term, (counts.get(term) ?? 0) + 1);
    return { operation, counts, length: all.length };
  });
  const averageLength = documents.reduce((sum, each) => sum + each.length, 0) / documents.length || 1;
  const queryTerms = [...new Set(terms)];
  const inverse = new Map(
    queryTerms.map((term) => {
      const having = documents.filter((each) => each.counts.has(term)).length;
      return [term, Math.log(1 + (documents.length - having + 0.5) / (having + 0.5))];
    }),
  );
  return documents
    .map((each, index) => {
      let score = 0;
      for (const term of queryTerms) {
        const frequency = each.counts.get(term) ?? 0;
        if (frequency === 0) continue;
        const norm = frequency + K1 * (1 - B + (B * each.length) / averageLength);
        score += (inverse.get(term) ?? 0) * ((frequency * (K1 + 1)) / norm);
      }
      return { operation: each.operation, score, index };
    })
    .filter((each) => each.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, limit)
    .map((each) => each.operation);
}
