import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { dangerouslyStorePersonPhoto } from "./person-photo.repo.ts";
import { findPersonPhoto, findPhotoVersions } from "./person-photo.ts";

const ana = { subject: "sub-ana", email: "ana@example.com", name: "Ana" };
const bea = { subject: "sub-bea", email: "bea@example.com", name: "Bea" };
const lin = { subject: "sub-lin", email: "lin@other.example", name: "Lin" };

const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9]);

// fails if: a stored photo does not read back, with its type and the moment it was stored as its version, for a person
// of the same workspace and for the person themself
it("a stored photo reads back for the people of the person's workspace", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ana);
  const member = await personIn(deps, owner.auth.workspaceId, bea, "member");

  await dangerouslyStorePersonPhoto(
    deps.db,
    member.auth.userId,
    { mediaType: "image/jpeg", content: jpeg },
    new Date(1000),
  );

  const expected = { mediaType: "image/jpeg", content: jpeg, version: "1000" };
  expect(await findPersonPhoto(deps, owner.auth, member.auth.userId)).toEqual(expected);
  expect(await findPersonPhoto(deps, member.auth, member.auth.userId)).toEqual(expected);
  expect(await findPhotoVersions(deps.db, owner.auth, [owner.auth.userId, member.auth.userId])).toEqual(
    new Map([[member.auth.userId, "1000"]]),
  );
});

// fails if: storing again keeps the old photo, or adds a second one
it("signing in again replaces the photo and its version", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ana);

  await dangerouslyStorePersonPhoto(
    deps.db,
    owner.auth.userId,
    { mediaType: "image/jpeg", content: jpeg },
    new Date(1000),
  );
  await dangerouslyStorePersonPhoto(
    deps.db,
    owner.auth.userId,
    { mediaType: "image/png", content: png },
    new Date(2000),
  );

  expect(await findPersonPhoto(deps, owner.auth, owner.auth.userId)).toEqual({
    mediaType: "image/png",
    content: png,
    version: "2000",
  });
});

// fails if: a person of another workspace, or a removed one's colleague, reads the photo or learns it exists
it("the photo is not found from another workspace, nor once the person was removed", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ana);
  const member = await personIn(deps, owner.auth.workspaceId, bea, "member");
  const outsider = await ownerOfNewWorkspace(deps, lin, "Other");
  await dangerouslyStorePersonPhoto(
    deps.db,
    member.auth.userId,
    { mediaType: "image/jpeg", content: jpeg },
    new Date(1000),
  );

  expect(await findPersonPhoto(deps, outsider.auth, member.auth.userId)).toBeUndefined();
  expect(await findPhotoVersions(deps.db, outsider.auth, [member.auth.userId])).toEqual(new Map());

  await deps.db.$client.query("update workspace_member set status = 'removed', removed_at = now() where user_id = $1", [
    member.auth.userId,
  ]);
  expect(await findPersonPhoto(deps, owner.auth, member.auth.userId)).toBeUndefined();
  expect(await findPhotoVersions(deps.db, owner.auth, [member.auth.userId])).toEqual(new Map());
});

// fails if: a person who never had a photo reads as having one
it("a person without a photo has none", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ana);

  expect(await findPersonPhoto(deps, owner.auth, owner.auth.userId)).toBeUndefined();
});
