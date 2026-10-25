import { expect, it } from "vitest";
import { checkServerUrl, isPublicAddress } from "./server-address.ts";

// fails if: an address of the machine, of the private network, of the cloud's metadata or reserved counts as public
it.each([
  { address: "127.0.0.1", expected: false },
  { address: "127.255.255.254", expected: false },
  { address: "10.0.0.1", expected: false },
  { address: "172.16.0.1", expected: false },
  { address: "172.31.255.255", expected: false },
  { address: "192.168.1.1", expected: false },
  { address: "169.254.169.254", expected: false },
  { address: "100.64.0.1", expected: false },
  { address: "0.0.0.0", expected: false },
  { address: "224.0.0.1", expected: false },
  { address: "255.255.255.255", expected: false },
  { address: "198.18.0.1", expected: false },
  { address: "::1", expected: false },
  { address: "::", expected: false },
  { address: "fc00::1", expected: false },
  { address: "fd12:3456::1", expected: false },
  { address: "fe80::1", expected: false },
  { address: "ff02::1", expected: false },
  { address: "::ffff:127.0.0.1", expected: false },
  { address: "::ffff:10.1.2.3", expected: false },
  { address: "64:ff9b::a00:1", expected: false },
  { address: "2001:db8::1", expected: false },
  { address: "not an address", expected: false },
  { address: "8.8.8.8", expected: true },
  { address: "172.32.0.1", expected: true },
  { address: "35.190.0.1", expected: true },
  { address: "2606:4700::1111", expected: true },
  { address: "::ffff:8.8.8.8", expected: true },
])("$address is public: $expected", ({ address, expected }) => {
  expect(isPublicAddress(address)).toBe(expected);
});

// fails if: an address that is not https on a public name is accepted, or the allowed hosts reach beyond themselves
it.each([
  { url: "https://mcp.linear.app/mcp", allowed: [], expected: "https://mcp.linear.app/mcp" },
  { url: "https://mcp.linear.app:8443/mcp?x=1", allowed: [], expected: "https://mcp.linear.app:8443/mcp?x=1" },
  { url: "http://mcp.linear.app/mcp", allowed: [], expected: null },
  { url: "ftp://mcp.linear.app/mcp", allowed: [], expected: null },
  { url: "not a url", allowed: [], expected: null },
  { url: "https://agora:secret@mcp.linear.app/mcp", allowed: [], expected: null },
  { url: "https://token@mcp.linear.app/mcp", allowed: [], expected: null },
  { url: "https://localhost/mcp", allowed: [], expected: null },
  { url: "https://api.localhost/mcp", allowed: [], expected: null },
  { url: "https://10.0.0.1/mcp", allowed: [], expected: null },
  { url: "https://127.0.0.1/mcp", allowed: [], expected: null },
  { url: "https://[::1]/mcp", allowed: [], expected: null },
  { url: "https://[::ffff:7f00:1]/mcp", allowed: [], expected: null },
  { url: "https://169.254.169.254/latest/meta-data", allowed: [], expected: null },
  { url: "https://2130706433/mcp", allowed: [], expected: null },
  { url: "https://8.8.8.8/mcp", allowed: [], expected: "https://8.8.8.8/mcp" },
  { url: "http://127.0.0.1:4100/mcp", allowed: ["127.0.0.1:4100"], expected: "http://127.0.0.1:4100/mcp" },
  { url: "http://127.0.0.1:4101/mcp", allowed: ["127.0.0.1:4100"], expected: null },
  { url: "http://localhost:4100/mcp", allowed: ["127.0.0.1:4100"], expected: null },
  { url: "http://user:pw@127.0.0.1:4100/mcp", allowed: ["127.0.0.1:4100"], expected: null },
])("$url with $allowed allowed: $expected", ({ url, allowed, expected }) => {
  expect(checkServerUrl(url, new Set(allowed))?.url.href ?? null).toBe(expected);
});
