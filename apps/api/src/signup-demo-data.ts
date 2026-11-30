import type { Deps } from "@agora/domain";

// #1413 (ADR-0173): the people of the open sign-up walkthrough, who signed in once and belong to no workspace yet:
// one creates their own, the other is invited by Northwind's Owner; #1412: the third subscribes to a plan at the end of
// their first run. Made up, as the sample data of #133.

const NEWCOMERS = [
  { name: "Nora Novak", email: "nora@newcomer.test" },
  { name: "Otto Ortiz", email: "otto@newcomer.test" },
  { name: "Paula Pires", email: "paula@newcomer.test" },
];

/**
 * Writes the newcomers, each without a workspace. A person already there is left as they are, so running it again
 * changes nothing. It refuses where the identity offers no direct sign-in, which the configuration allows only with
 * DEV_SIGN_IN=true in development.
 */
export async function seedSignUpDemoData(deps: Pick<Deps, "identity">): Promise<void> {
  const direct = deps.identity.directSignIn;
  if (!direct) throw new Error("The sign-up demo data needs DEV_SIGN_IN=true and NODE_ENV=development");
  const people = await direct.listPeople();
  for (const newcomer of NEWCOMERS) {
    if (!people.some((person) => person.email === newcomer.email)) await direct.createPerson(newcomer);
  }
}
