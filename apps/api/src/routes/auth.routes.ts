import {
  EmailSignInBody,
  fromPublicId,
  SignInAsParam,
  SignInParam,
  type SignInPeopleResponse,
  SignInQuery,
  toPublicId,
} from "@agora/contracts";
import type { Deps } from "@agora/domain";
import { factory } from "../http/factory.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";

const notFound = { status: 404, code: "not_found", title: "Not found" } as const;

/**
 * The login. Only these routes reach the identity provider: everything else under /auth answers 404, including
 * the routes the library would expose on its own (ADR-0020, ADR-0026). `/people` and `/sign-in-as` answer only
 * where the provider offers a direct sign-in, and 404 like a missing route everywhere else.
 */
export const authRoutes = (deps: Deps) => {
  // Before any validation: where there is no direct sign-in, nothing about these routes may differ from a missing one.
  const offersDirectSignIn = factory.createMiddleware(async (c, next) => {
    if (!deps.identity.directSignIn) return problem(c, notFound);
    await next();
  });
  return (
    factory
      .createApp()
      .get("/sign-in/:provider", validate("param", SignInParam), validate("query", SignInQuery), (c) =>
        deps.identity.startSignIn(
          c.req.raw,
          { provider: c.req.valid("param").provider, returnTo: c.req.valid("query").returnTo ?? "/" },
          c.get("logger"),
        ),
      )
      .get("/people", offersDirectSignIn, async (c) => {
        const people = (await deps.identity.directSignIn?.listPeople()) ?? [];
        const body: SignInPeopleResponse = {
          people: people.map((person) => ({
            id: toPublicId("user", person.id),
            name: person.name,
            email: person.email,
            workspaceName: person.workspaceName,
          })),
        };
        return c.json(body, 200);
      })
      .get(
        "/sign-in-as/:userId",
        offersDirectSignIn,
        validate("param", SignInAsParam),
        validate("query", SignInQuery),
        async (c) => {
          // SignInAsParam only lets a user id through, so the conversion always has a value.
          const userId = fromPublicId("user", c.req.valid("param").userId) ?? "";
          const response = await deps.identity.directSignIn?.signInAs(
            c.req.raw,
            { userId, returnTo: c.req.valid("query").returnTo ?? "/" },
            c.get("logger"),
          );
          return response ?? problem(c, notFound);
        },
      )
      .get("/callback/:provider", validate("param", SignInParam), (c) =>
        deps.identity.finishSignIn(c.req.raw, c.req.valid("param").provider, c.get("logger")),
      )
      // The same answer whether or not the address has an account: the route does not tell who signs in here.
      .post("/email-link", validate("json", EmailSignInBody), async (c) => {
        const { email, returnTo } = c.req.valid("json");
        const sent = await deps.identity.sendSignInLink(
          c.req.raw,
          { email, returnTo: returnTo ?? "/" },
          c.get("logger"),
        );
        if (!sent.ok) return problem(c, { status: 429, code: "bad_request", title: "Too many requests" });
        return c.body(null, 204);
      })
      // The address in the email is the library's (`/api/auth/magic-link/verify` on the web, proxied here).
      .get("/magic-link/verify", (c) => deps.identity.finishEmailSignIn(c.req.raw, c.get("logger")))
      .post("/sign-out", async (c) => {
        const response = await deps.identity.signOut(c.req.raw, c.get("logger"));
        if (response.ok) return response;
        // ADR-0011: the library's refusal body never reaches the browser; the web decides by our Problem.
        switch (response.status) {
          case 403:
            return problem(c, { status: 403, code: "bad_request", title: "Request from an untrusted origin" });
          case 429:
            return problem(c, { status: 429, code: "bad_request", title: "Too many requests" });
          default:
            throw new Error(`The identity provider answered ${response.status} to a sign-out`);
        }
      })
  );
};
