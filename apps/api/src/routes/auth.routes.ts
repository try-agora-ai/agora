import { SignInParam, SignInQuery } from "@agora/contracts";
import type { Deps } from "@agora/domain";
import { factory } from "../http/factory.ts";
import { validate } from "../http/validate.ts";

/**
 * The login. Only these three routes reach the identity provider: everything else under /auth answers 404,
 * including the routes the library would expose on its own (ADR-0020).
 */
export const authRoutes = (deps: Deps) =>
  factory
    .createApp()
    .get("/sign-in/:provider", validate("param", SignInParam), validate("query", SignInQuery), (c) =>
      deps.identity.startSignIn(
        c.req.raw,
        { provider: c.req.valid("param").provider, returnTo: c.req.valid("query").returnTo ?? "/" },
        c.get("logger"),
      ),
    )
    .get("/callback/:provider", validate("param", SignInParam), (c) =>
      deps.identity.finishSignIn(c.req.raw, c.req.valid("param").provider, c.get("logger")),
    )
    .post("/sign-out", (c) => deps.identity.signOut(c.req.raw, c.get("logger")));
