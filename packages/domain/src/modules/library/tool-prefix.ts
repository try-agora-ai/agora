import { catalogIdOf } from "./tool-catalog.ts";

// #1401 (ADR-0166): a Tool's prefix, `<service>_<alias>`, names its actions as `<prefix>__<operation>`. Chosen once, when
// the Tool is created, unique in the workspace (a retired Tool keeps its own), and never changed: an old name keeps its
// owner.

/** The longest prefix, so an action's name (`<prefix>__<operation>`, up to 64) keeps the operation. */
const TOOL_PREFIX_MAX = 24;
/** The service part of a suggestion, so the account still fits. */
const SERVICE_MAX = 12;

/** Mail services whose domain says nothing of the account: their address is named by its local part. */
const MAIL_SERVICES = new Set([
  "gmail",
  "googlemail",
  "outlook",
  "hotmail",
  "live",
  "yahoo",
  "icloud",
  "proton",
  "protonmail",
]);

const slug = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");

const trimmed = (text: string, max: number) => text.slice(0, max).replace(/_+$/, "");

/** The account as a word: the organisation of an address (`bot@acme.com` → `acme`), or the account's own words. */
function alias(accountName: string): string {
  const address = /^([^@\s]+)@([^@.\s]+)\.[^@\s]+$/.exec(accountName.trim());
  if (!address) return slug(accountName);
  const [, local = "", domain = ""] = address;
  return slug(MAIL_SERVICES.has(domain.toLowerCase()) ? local : domain);
}

/**
 * The prefix suggested for a new Tool: the catalog's id of its server, or its name, then its account, when that says
 * something more (a Tool connected by OAuth is named by its own name, ADR-0077).
 */
export function suggestToolPrefix(tool: { name: string; serverUrl: string; accountName: string }): string {
  const service = trimmed(catalogIdOf(tool.serverUrl) ?? slug(tool.name), SERVICE_MAX) || "tool";
  const account = alias(tool.accountName);
  const base = account === "" || account === service || account === slug(tool.name) ? service : `${service}_${account}`;
  return trimmed(base, TOOL_PREFIX_MAX);
}

/** `wanted`, or `wanted_2`, `wanted_3`… cut to fit, the first that no Tool of the workspace has in `taken`. */
export function freeToolPrefix(wanted: string, taken: ReadonlySet<string>): string {
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? "" : `_${n}`;
    const prefix = `${trimmed(wanted, TOOL_PREFIX_MAX - suffix.length)}${suffix}`;
    if (!taken.has(prefix)) return prefix;
  }
}
