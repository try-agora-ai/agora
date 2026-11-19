import { expect, it } from "vitest";
import { findPersonPhoto, findPhotoVersions, listMemberRecords } from "../../modules/identity/index.ts";
import { userPhoto } from "../../schema.ts";
import { makeTestDeps, testIdentity } from "../../testing/deps.ts";
import type { FakeAccount } from "../../testing/fakes/oauth-providers.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { signIn } from "../../testing/sign-in.ts";

// ADR-0137 (#1203): at the end of a login with Google or Microsoft, the photo of the provider's profile is copied to the
// Ágora; the provider is faked at the network edge, so the fetch and what is kept run for real.

const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]);

const ada = (photo?: FakeAccount["photo"]): FakeAccount => ({
  subject: "sub-ada",
  email: "ada@example.com",
  name: "Ada Lovelace",
  ...(photo && { photo }),
});

/** Signs in with the provider, then reads the person's photo as the Owner of the workspace they create. */
async function photoAfterSignIn(
  deps: ReturnType<typeof makeTestDeps>,
  provider: "google" | "microsoft",
  account: FakeAccount,
) {
  await signIn(deps, provider, account);
  const { auth } = await ownerOfNewWorkspace(deps, account);
  return findPersonPhoto(deps, auth, auth.userId);
}

// fails if: the login does not keep the provider's photo, or keeps the type the provider said instead of the bytes'
it.each([
  { provider: "google" as const, address: "https://lh3.googleusercontent.com/a/sub-ada=s96-c" },
  { provider: "microsoft" as const, address: "https://graph.microsoft.com/v1.0/me/photos/96x96/$value" },
])("signing in with $provider keeps the profile photo", async ({ provider, address }) => {
  const deps = makeTestDeps();

  const photo = await photoAfterSignIn(deps, provider, ada({ bytes: jpeg, contentType: "application/octet-stream" }));

  expect(photo).toEqual({ mediaType: "image/jpeg", content: jpeg, version: "1767225600000" });
  expect(deps.oauth.photoRequests).toEqual([address]);
});

// fails if: signing in again keeps the old photo instead of the provider's current one
it.each(["google" as const, "microsoft" as const])("signing in again with %s replaces the photo", async (provider) => {
  const deps = makeTestDeps();
  await signIn(deps, provider, ada({ bytes: jpeg, contentType: "image/jpeg" }));

  const photo = await photoAfterSignIn(deps, provider, ada({ bytes: png, contentType: "image/png" }));

  expect(photo).toMatchObject({ mediaType: "image/png", content: png });
});

// fails if: a photo removed at the provider stays in the Ágora after the next login
it("a Microsoft account whose photo was removed has none after signing in again", async () => {
  const deps = makeTestDeps();
  await signIn(deps, "microsoft", ada({ bytes: jpeg, contentType: "image/jpeg" }));

  await signIn(deps, "microsoft", ada());
  const { auth } = await ownerOfNewWorkspace(deps, ada());

  expect(await findPersonPhoto(deps, auth, auth.userId)).toBeUndefined();
  expect(await findPhotoVersions(deps.db, auth, [auth.userId])).toEqual(new Map());
  expect((await listMemberRecords(deps.db, auth)).map((member) => [member.name, member.photoVersion])).toEqual([
    ["Ada Lovelace", null],
  ]);
});

// fails if: a photo that comes back after being removed stays hidden, or takes the place of the removed row (ADR-0024)
it("a Microsoft photo that comes back after being removed shows again", async () => {
  const deps = makeTestDeps();
  await signIn(deps, "microsoft", ada({ bytes: jpeg, contentType: "image/jpeg" }));
  await signIn(deps, "microsoft", ada());

  const photo = await photoAfterSignIn(deps, "microsoft", ada({ bytes: png, contentType: "image/png" }));

  expect(photo).toMatchObject({ mediaType: "image/png", content: png });
  const rows = await deps.db.$client.query<{ status: string }>(
    "select status from user_photo order by created_at, status",
  );
  expect(rows.rows.map((row) => row.status).sort()).toEqual(["active", "removed"]);
});

// fails if: a Google account without a photo makes a request, or an account without one gets one
it.each([
  { provider: "google" as const, requests: [] },
  { provider: "microsoft" as const, requests: ["https://graph.microsoft.com/v1.0/me/photos/96x96/$value"] },
])("a $provider account without a photo has none", async ({ provider, requests }) => {
  const deps = makeTestDeps();

  expect(await photoAfterSignIn(deps, provider, ada())).toBeUndefined();
  expect(deps.oauth.photoRequests).toEqual(requests);
});

// fails if: a provider failing to serve the photo, or serving something that is not an image we serve, fails the login,
// is kept, or puts the photo's address in the log
it.each([
  { name: "the provider fails", photo: "unavailable" as const, reason: "provider_error" },
  {
    name: "an SVG",
    photo: { bytes: new TextEncoder().encode("<svg onload=alert(1)/>"), contentType: "image/jpeg" },
    reason: "unsupported_type",
  },
  { name: "a redirect to another host", photo: "redirect" as const, reason: "redirected" },
  {
    name: "a photo over 512 KB",
    photo: { bytes: new Uint8Array(524_289).fill(0xff), contentType: "image/jpeg" },
    reason: "too_large",
  },
])("$name: the login goes on without a photo", async ({ photo, reason }) => {
  const deps = makeTestDeps();

  expect(await photoAfterSignIn(deps, "google", ada(photo))).toBeUndefined();
  expect(deps.logger.lines).toContainEqual(
    expect.objectContaining({ level: "warn", msg: "profile photo not kept", provider: "google", reason }),
  );
  expect(JSON.stringify(deps.logger.lines)).not.toContain("googleusercontent");
});

// fails if: a photo fetched but not stored (the database refusing it) fails the login instead of leaving the initials
it("a photo that cannot be stored leaves the login open, without a photo", async () => {
  const deps = makeTestDeps();
  const insert = Reflect.get(deps.db, "insert");
  const refusingPhotos = new Proxy(deps.db, {
    get: (target, key) =>
      key === "insert"
        ? (table: Parameters<typeof insert>[0]) => {
            if (table === userPhoto) throw new Error("user_photo refused the row");
            return insert.call(target, table);
          }
        : Reflect.get(target, key),
  });
  const identity = testIdentity({ ...deps, db: refusingPhotos }, deps.logger);

  const headers = await signIn({ ...deps, identity }, "google", ada({ bytes: jpeg, contentType: "image/jpeg" }));

  expect((await identity.readSession(headers))?.user.email).toBe("ada@example.com");
  expect(deps.logger.lines).toContainEqual(
    expect.objectContaining({
      level: "warn",
      msg: "profile photo not kept",
      provider: "google",
      reason: "store_failed",
    }),
  );
});

// fails if: a body without a size is read to its end before the ceiling is checked, instead of being cancelled past it
it("a photo whose body never ends is cancelled past 512 KB, and the login goes on", async () => {
  const deps = makeTestDeps();

  expect(await photoAfterSignIn(deps, "google", ada("endless"))).toBeUndefined();
  expect(deps.oauth.endlessCancelled).toBe(true);
  expect(deps.logger.lines).toContainEqual(
    expect.objectContaining({ level: "warn", msg: "profile photo not kept", provider: "google", reason: "too_large" }),
  );
});
