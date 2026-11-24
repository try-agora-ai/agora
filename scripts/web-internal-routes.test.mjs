import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const template = readFileSync(new URL("../apps/web/nginx.conf.template", import.meta.url), "utf8");

/** The server's top-level locations: `location [=|^~] <path> { … }`, with the body as written. */
const locations = [...template.matchAll(/^ {2}location (?:(=|\^~) )?(\S+) \{\n([\s\S]*?)^ {2}\}/gm)].map(
  ([, modifier, path, body]) => ({ modifier: modifier ?? "", path, body }),
);

/** The location nginx picks for a path: the exact one, else the longest prefix (the template has no regex). */
function select(path) {
  assert.doesNotMatch(template, /^\s*location ~/m, "a regex location needs this test to follow nginx's order");
  return (
    locations.find((location) => location.modifier === "=" && location.path === path) ??
    locations
      .filter((location) => location.modifier !== "=" && path.startsWith(location.path))
      .sort((a, b) => b.path.length - a.path.length)[0]
  );
}

const proxies = (location) => location.body.includes("include /etc/nginx/snippets/api-proxy.conf;");

// fails if: the web forwards an internal route of the API that only the services on the private network call (#1272)
test("the web refuses every internal route of the API with a 404, without calling the API", () => {
  for (const path of [
    "/api/internal/call-bridge/calls/call_x/turns",
    "/api/internal/meeting-gateway/work",
    "/api/internal/calendar/invites",
    "/api/internal/call-media/webhooks/other",
    "/api/internal/call-media/",
    "/api/internal/payments/webhooks/other",
    "/api/internal/payments/",
    "/api/internal/",
  ]) {
    const location = select(path);
    assert.ok(location, `no location serves ${path}`);
    assert.equal(proxies(location), false, `${path} reaches the API through ${location.path}`);
    assert.match(location.body, /return 404 /, `${path} is not refused with 404`);
  }
});

// fails if: LiveKit Cloud or (ADR-0150) Stripe, outside the private network, can no longer deliver their webhooks
// (#1219, #1333)
test("only the media server's and the payment provider's webhooks pass from /api/internal/ to the API", () => {
  for (const path of ["/api/internal/call-media/webhooks", "/api/internal/payments/webhooks"]) {
    const webhook = select(path);
    assert.equal(webhook?.modifier, "=");
    assert.ok(proxies(webhook));
  }
  const passing = locations.filter((location) => location.path.startsWith("/api/internal/") && proxies(location));
  assert.deepEqual(
    passing.map((location) => location.path),
    ["/api/internal/call-media/webhooks", "/api/internal/payments/webhooks"],
  );
});

// fails if: the refusal reaches the public routes of the API
test("the rest of /api still goes to the API", () => {
  for (const path of ["/api/health", "/api/realtime", "/api/internals", "/api/rooms/room_x/internal/y"]) {
    assert.ok(proxies(select(path)), `${path} no longer reaches the API`);
  }
});
