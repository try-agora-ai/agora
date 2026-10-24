import type { Deps } from "@agora/domain";
import { recordOriginRefusal } from "@agora/telemetry";
import { factory } from "../factory.ts";
import { problem } from "../problem.ts";

/** Methods that change nothing: a browser may send them from anywhere, with the cookie, and they stay harmless. */
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * ADR-0055: a request that may change state and carries a cookie runs only when the browser says it comes from the
 * app's own origin, the one of BETTER_AUTH_URL (`deps.webOrigin`). SameSite=Lax does not stop a page of another
 * origin of the same site, so only the Origin header tells them apart. An Origin that is missing or `null` is refused
 * too, as Better Auth does: every browser the app supports sends it on these methods. The Host header is never read,
 * since whoever sends the request chooses it.
 */
export const requireAppOrigin = (deps: Pick<Deps, "webOrigin">) =>
  factory.createMiddleware(async (c, next) => {
    // Without a cookie there is no session to borrow; the route answers as to anyone else.
    if (SAFE_METHODS.has(c.req.method) || !c.req.header("cookie")) return next();
    const origin = c.req.header("origin");
    if (origin === deps.webOrigin) return next();

    const reason = origin === undefined ? "missing" : origin === "null" ? "null" : "untrusted";
    recordOriginRefusal(reason);
    // The reason only: the origin sent is the caller's text, and the cookie a credential.
    c.get("logger").warn("request refused for its origin", { method: c.req.method, reason });
    return problem(c, { status: 403, code: "bad_request", title: "Request from an untrusted origin" });
  });
