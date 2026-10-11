import { GreetingQuery, type GreetingResponse } from "@agora/contracts";
import { type Deps, type Greeting, greet } from "@agora/domain";
import { factory } from "../http/factory.ts";
import { validate } from "../http/validate.ts";

const toGreetingDto = (greeting: Greeting): GreetingResponse => ({
  message: greeting.message,
  servedAt: greeting.servedAt.toISOString(),
});

// Example route: input and output in the formats of `@agora/contracts`.
export const exampleRoutes = (deps: Deps) =>
  factory.createApp().get("/greeting", validate("query", GreetingQuery), (c) => {
    const greeting = greet(deps, c.req.valid("query"));
    return c.json(toGreetingDto(greeting), 200);
  });
