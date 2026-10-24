import { RoomListResponse, SignInPeopleResponse } from "@agora/contracts";
import { cookiesOf, makeTestDeps } from "@agora/domain/testing";
import { expect } from "vitest";
import { createApp } from "../app.ts";
import { seedSampleData } from "../sample-data.ts";
import { expectJson } from "./expect-json.ts";

// The sample data of the seed tests, read through the API as the sign-in page and the web read it.

type App = ReturnType<typeof createApp>;

/** The API of `DEV_SIGN_IN=true` with the sample data in it. */
export async function seeded() {
  const deps = makeTestDeps({}, { directSignIn: true });
  await seedSampleData(deps);
  return { deps, app: createApp(deps) };
}

/**
 * Signs in as the person with `email` through the routes, as the sign-in page does; returns the cookie and the app's
 * origin, which the browser sends with every change (ADR-0055).
 */
export async function signInAs(app: App, email: string) {
  const { people } = await expectJson(await app.request("/auth/people"), 200, SignInPeopleResponse);
  const person = people.find((candidate) => candidate.email === email);
  const response = await app.request(`/auth/sign-in-as/${person?.id}`);
  expect(response.status).toBe(302);
  return { cookie: cookiesOf(response), origin: "http://web.test" };
}

export async function roomsOf(app: App, headers: { cookie: string }) {
  return (await expectJson(await app.request("/rooms", { headers }), 200, RoomListResponse)).rooms;
}
