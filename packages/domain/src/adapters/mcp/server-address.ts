import { BlockList, isIP } from "node:net";

// ADR-0063: the defence of the API against SSRF. A Tool's address is the Owner's text, and the API calls it from inside
// the network of the service: only `https`, never with a credential in the address, and only to a public address, as
// written or as its name resolves. The resolution is checked again when the connection opens, so a name that answers
// a public address first and a private one after (DNS rebinding) is refused too. TOOL_SERVER_ALLOWED_HOSTS names the
// hosts (`host:port`, as in the URL) that development and the tests serve over plain HTTP on this machine.

const BLOCKED = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8],
  ["100.64.0.0", 10], // shared address space (carrier-grade NAT)
  ["127.0.0.0", 8],
  ["169.254.0.0", 16], // link-local, the cloud's metadata among them
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, the broadcast address among them
] as const) {
  BLOCKED.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["64:ff9b::", 96], // NAT64: an IPv4 address behind it
  ["100::", 64],
  ["2001:db8::", 32],
  ["fc00::", 7], // unique local
  ["fe80::", 10], // link-local
  ["ff00::", 8], // multicast
] as const) {
  BLOCKED.addSubnet(network, prefix, "ipv6");
}

/** The IPv4 address an IPv4-mapped IPv6 address carries (`::ffff:10.0.0.1`, `::ffff:a00:1`), if it is one. */
function mappedIPv4(address: string): string | undefined {
  const match = /^::ffff:(.+)$/i.exec(address);
  if (!match?.[1]) return undefined;
  if (isIP(match[1]) === 4) return match[1];
  const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(match[1]);
  if (!hex?.[1] || !hex[2]) return undefined;
  const [high, low] = [Number.parseInt(hex[1], 16), Number.parseInt(hex[2], 16)];
  return [high >> 8, high & 255, low >> 8, low & 255].join(".");
}

/** Whether `address`, an IP address, is one a request from the API may go to: not of this machine nor of a private network. */
export function isPublicAddress(address: string): boolean {
  const mapped = mappedIPv4(address);
  if (mapped !== undefined) return isPublicAddress(mapped);
  const family = isIP(address);
  if (family === 0) return false;
  return !BLOCKED.check(address, family === 4 ? "ipv4" : "ipv6");
}

/** The hostname as `net` takes it: an IPv6 literal without its brackets. */
export const bareHostname = (url: URL): string => url.hostname.replace(/^\[(.*)\]$/, "$1");

/**
 * The server's address when it may be called, `undefined` when it is refused before anything is opened: not a URL,
 * not `https`, a user or password in it, a `localhost` name (RFC 6761), or a literal IP address that is not public.
 * `allowed` says it is one of `allowedHosts`, for which only the credential in the address is still refused.
 */
export function checkServerUrl(
  raw: string,
  allowedHosts: ReadonlySet<string>,
): { url: URL; allowed: boolean } | undefined {
  if (!URL.canParse(raw)) return undefined;
  const url = new URL(raw);
  if (url.username !== "" || url.password !== "") return undefined;
  if (allowedHosts.has(url.host)) {
    return url.protocol === "https:" || url.protocol === "http:" ? { url, allowed: true } : undefined;
  }
  if (url.protocol !== "https:") return undefined;
  const hostname = bareHostname(url).toLowerCase();
  if (hostname === "localhost" || hostname.endsWith(".localhost")) return undefined;
  if (isIP(hostname) !== 0 && !isPublicAddress(hostname)) return undefined;
  return { url, allowed: false };
}
