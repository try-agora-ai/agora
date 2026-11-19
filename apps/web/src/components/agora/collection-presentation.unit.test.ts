import { expect, it } from "vitest";
import {
  agentsKnowing,
  collectionAccess,
  collectionAudience,
  collectionMaintainers,
  collectionMetadata,
  collectionRole,
  contentManagement,
  editorAudience,
  impactOf,
  openPresentation,
  restrictSummary,
  revokePresentation,
} from "./collection-presentation.ts";

// fails if: legacy permission fallback ignores an explicit refusal or grants content management to a reader
it.each([
  [{ canManage: true }, true],
  [{ canManage: false }, false],
  [{ canManage: true, canManageContent: false }, false],
  [{ canManage: false, canManageContent: true }, true],
])("content management of %j is %s", (collection, expected) => expect(contentManagement(collection)).toBe(expected));

// fails if: an absent legacy audience receives a label, or either supported audience is mislabeled
it.each([
  [undefined, null],
  ["open", "Open to everyone"],
  ["restricted", "Restricted"],
] as const)("audience %s reads %s", (audience, expected) => expect(collectionAudience(audience)).toBe(expected));

// fails if: an empty or absent maintainer list shows a header, or multiple names lose their separator
it("names only the maintainers present", () => {
  expect(collectionMaintainers()).toBeNull();
  expect(collectionMaintainers([])).toBeNull();
  expect(collectionMaintainers([{ name: "Ana" }])).toBe("Maintained by Ana");
  expect(collectionMaintainers([{ name: "Ana" }, { name: "Bruno" }])).toBe("Maintained by Ana, Bruno");
});

// fails if: the select promotes Reader, loses Maintainer or accepts another role as Maintainer
it.each([
  ["reader", "reader"],
  ["maintainer", "maintainer"],
  ["unexpected", "reader"],
] as const)("role %s selects %s", (value, expected) => expect(collectionRole(value)).toBe(expected));

// fails if: open knowledge counts individual grants as its audience or claims that only Owners read it
it("open access explains universal reading without an individual access count or empty-owner message", () => {
  expect(collectionAccess({ name: "Docs", audience: "open" }, 2, 0)).toEqual({
    label: "Access",
    description:
      "Everyone in this workspace can read this Collection, including people who join later. Maintainers manage its name, description and access.",
    empty: null,
  });
});

// fails if: restricted and legacy access lose the complete count or the empty state
it.each(["restricted", undefined] as const)("%s access counts Owners and grants", (audience) => {
  expect(collectionAccess({ name: "Docs", audience }, 2, 3)).toEqual({
    label: "Access · 5",
    description: "People with access can use Docs and give it to the agents they edit. Owners always have access.",
    empty: null,
  });
  expect(collectionAccess({ name: "Docs", audience }, 2, 0)).toEqual({
    label: "Access · 2",
    description: "People with access can use Docs and give it to the agents they edit. Owners always have access.",
    empty: "Only Owners have access to Docs. Give access to people of the workspace so they can use it in their Rooms.",
  });
});

// fails if: the editor confuses a change of audience with creation or omits either audience explanation
it.each([
  [
    "open",
    false,
    "Everyone in this workspace, including people who join later, can read this Collection. You can assign maintainers in Access after creating it.",
  ],
  [
    "open",
    true,
    "Everyone in this workspace, including people who join later, can read this Collection. Change it from the Access tab, which shows who loses access first.",
  ],
  [
    "restricted",
    false,
    "Only Owners and people given access can read this Collection. You can assign maintainers in Access after creating it.",
  ],
  [
    "restricted",
    true,
    "Only Owners and people given access can read this Collection. Change it from the Access tab, which shows who loses access first.",
  ],
  [
    "",
    false,
    "Only Owners and people given access can read this Collection. You can assign maintainers in Access after creating it.",
  ],
] as const)("editor audience %s while editing %s", (audience, editing, expected) =>
  expect(editorAudience(audience, editing)).toBe(expected),
);

// fails if: role removal promises loss of reading for an open Collection or loses a person's former-member name
it("removing an open role preserves reading in the confirmation", () => {
  expect(revokePresentation({ name: "Docs", audience: "open" }, { name: "Bruno" })).toEqual({
    title: "Remove Bruno's role?",
    description:
      "Bruno's individual role in Docs will be removed. They can still read it and give it to agents because it is open to everyone in this workspace.",
    confirmLabel: "Remove role",
    submittingText: "Removing role…",
  });
});

// fails if: restricted removal loses its reading warning, or a former member loses their fallback name
it.each(["restricted", undefined] as const)("removing %s access warns about reading", (audience) => {
  expect(revokePresentation({ name: "Docs", audience }, { name: null })).toEqual({
    title: "Remove Former member's access?",
    description: "Former member can't use Docs or give it to agents anymore. You can give access again later.",
    confirmLabel: "Remove access",
    submittingText: "Removing access…",
  });
});

// fails if: public audience or maintainers disappear, or absent legacy metadata produces a separator
it.each([
  { collection: {}, expected: "" },
  { collection: { audience: "open" as const }, expected: "Open to everyone" },
  { collection: { audience: "restricted" as const }, expected: "Restricted" },
  { collection: { maintainers: [] }, expected: "" },
  { collection: { maintainers: [{ id: "user_bruno", name: "Bruno Costa" }] }, expected: "Maintained by Bruno Costa" },
  {
    collection: {
      audience: "open" as const,
      maintainers: [
        { id: "user_bruno", name: "Bruno Costa" },
        { id: "user_gabriela", name: "Gabriela Melo" },
      ],
    },
    expected: "Open to everyone · Maintained by Bruno Costa, Gabriela Melo",
  },
])("presents Collection metadata as $expected", ({ collection, expected }) => {
  expect(collectionMetadata(collection)).toBe(expected);
});

const room = (name: string) => ({ id: `room_${name}`, name });

// fails if: a person losing access does not say where they are suspended, counts other Rooms wrongly, or a kept person
// still reads as losing access (ADR-0104)
it.each([
  [{ rooms: [], otherRooms: 0 }, false, "Loses access"],
  [{ rooms: [room("HR")], otherRooms: 0 }, false, "Loses access · suspended in HR"],
  [{ rooms: [room("HR"), room("Ops")], otherRooms: 0 }, false, "Loses access · suspended in HR and Ops"],
  [{ rooms: [room("HR"), room("Ops")], otherRooms: 2 }, false, "Loses access · suspended in HR, Ops and 2 other Rooms"],
  [{ rooms: [], otherRooms: 1 }, false, "Loses access · suspended in 1 other Room"],
  [{ rooms: [room("HR")], otherRooms: 1 }, true, "Keeps reading · given access"],
])("the impact on %j, kept %s, reads %s", (person, keeps, expected) => expect(impactOf(person, keeps)).toBe(expected));

// fails if: the count of who loses access is wrong in number, or forgets who always keeps it
it.each([
  [0, "Nobody else loses access. Owners and maintainers keep it."],
  [1, "1 person loses access. Owners and maintainers keep it."],
  [3, "3 people lose access. Owners and maintainers keep it."],
])("restricting with %i losing reads %s", (losing, expected) => expect(restrictSummary(losing)).toBe(expected));

// fails if: opening does not ask about the Collection by name or say that suspended people and agents come back
it("opening asks about the Collection by name and says who comes back", () => {
  expect(openPresentation("Payroll")).toEqual({
    title: "Open Payroll to everyone?",
    description:
      "Everyone in this workspace, including people who join later, can read it and give it to their agents. People and agents suspended only for lacking it come back.",
    confirmLabel: "Open to everyone",
    submittingText: "Opening to everyone…",
  });
});

// fails if: the agents that know the Collection are not named, or none reads as an empty line
it.each([
  [[], "No agent knows it."],
  [
    [{ name: "Iris" }, { name: "Atlas" }],
    "Agents that know it: Iris and Atlas. In each Room, they only answer with what every member can read.",
  ],
])("the agents %j read %s", (agents, expected) => expect(agentsKnowing(agents)).toBe(expected));
