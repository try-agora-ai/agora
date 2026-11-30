import type { CollectionResponse } from "@agora/contracts";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { CollectionEditor } from "./collection-editor.tsx";

// #1409: a Collection restricted to an area is created in one step, choosing its groups, the creator's suggested, and
// people.

const ADA = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a401";
const GRACE = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a402";
const SALES = "group_0199e5c2-7f3a-7b4c-8d5e-6f708192a4e1";
const OPS = "group_0199e5c2-7f3a-7b4c-8d5e-6f708192a4e2";
const GROUPS = {
  status: 200,
  body: {
    groups: [
      { id: OPS, name: "Operations", createdAt: "2026-10-05T10:00:00.000Z", members: [{ id: GRACE, name: "Grace" }] },
      { id: SALES, name: "Sales", createdAt: "2026-10-05T10:00:00.000Z", members: [{ id: ADA, name: "Ada" }] },
    ],
  },
};
const BEA = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a403";
const member = (userId: string, name: string, role: "owner" | "member") => ({
  userId,
  name,
  email: `${name.toLowerCase()}@acme.test`,
  photoVersion: null,
  role,
  canCreateAgents: false,
  allowedToCreateAgents: false,
});
const MEMBERS = {
  status: 200,
  body: {
    members: [member(ADA, "Ada", "owner"), member(GRACE, "Grace", "member"), member(BEA, "Bea", "member")],
    invites: [],
  },
};
const CREATED: CollectionResponse = {
  id: "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a4c1",
  name: "Sales playbook",
  items: [],
  createdAt: "2026-10-05T10:00:00.000Z",
  canManage: true,
  audience: "restricted",
};

type Routes = Parameters<typeof fakeApiFetch>[0];

function renderNew(groups: Routes[string], members: Routes[string] = MEMBERS) {
  const api = fakeApiFetch({
    "/api/members": members,
    "/api/library/data-sources": { status: 200, body: { dataSources: [] } },
    "/api/groups": groups,
    "POST /api/collections": { status: 201, body: CREATED },
  });
  const saved: string[] = [];
  render(
    <CollectionEditor
      client={createApiClient({ fetch: api.fetch })}
      collectionId={null}
      creatorId={ADA}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => saved.push("signed out")}
      onCancel={() => saved.push("cancel")}
      onSaved={(id) => saved.push(id)}
    />,
  );
  return { api, saved };
}

// fails if: Restricted does not offer the groups and people, does not suggest the creator's group, offers Owners, or the
// chosen ones are not sent
it("restricting a new Collection suggests the creator's group and creates it for the groups chosen", async () => {
  const { api, saved } = renderNew(GROUPS);
  fireEvent.change(await screen.findByRole("textbox", { name: "Name" }), { target: { value: "Sales playbook" } });
  fireEvent.change(screen.getByRole("combobox", { name: "Audience" }), { target: { value: "restricted" } });

  const sales = await screen.findByRole("checkbox", { name: "Sales Your group" });
  const ops = screen.getByRole("checkbox", { name: "Operations" });
  expect(sales).toBeChecked();
  expect(ops).not.toBeChecked();
  fireEvent.click(ops);
  // Owners always read it, so only the other people are offered.
  expect(screen.queryByRole("checkbox", { name: "Ada" })).toBeNull();
  expect(screen.getByRole("checkbox", { name: "Grace" })).not.toBeChecked();
  fireEvent.click(screen.getByRole("checkbox", { name: "Bea" }));
  fireEvent.click(screen.getByRole("button", { name: "Create collection" }));

  await waitFor(() => expect(saved).toEqual([CREATED.id]));
  expect(api.bodies).toEqual([
    {
      name: "Sales playbook",
      description: "",
      audience: "restricted",
      items: [],
      groupIds: [SALES, OPS],
      userIds: [BEA],
    },
  ]);
});

// fails if: an open Collection sends groups, or groups and people that could not be read block the creation
it("an open Collection sends no groups, and a Collection is still created when the groups cannot be read", async () => {
  const forbidden = { status: 403, body: { type: "about:blank", title: "Forbidden", code: "forbidden" } };
  const { api, saved } = renderNew(forbidden, forbidden);
  fireEvent.change(await screen.findByRole("textbox", { name: "Name" }), { target: { value: "Sales playbook" } });
  fireEvent.change(screen.getByRole("combobox", { name: "Audience" }), { target: { value: "restricted" } });
  await waitFor(() => expect(api.requests).toContain("GET /api/groups"));
  expect(screen.queryByRole("checkbox")).toBeNull();
  fireEvent.change(screen.getByRole("combobox", { name: "Audience" }), { target: { value: "open" } });
  fireEvent.click(screen.getByRole("button", { name: "Create collection" }));

  await waitFor(() => expect(saved).toEqual([CREATED.id]));
  expect(api.bodies).toEqual([{ name: "Sales playbook", description: "", audience: "open", items: [] }]);
});
