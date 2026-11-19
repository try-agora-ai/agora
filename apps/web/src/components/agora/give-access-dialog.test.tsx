import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { expect, it } from "vitest";
import { portraitImages } from "@/testing/portrait-images.ts";
import { GiveAccessDialog } from "./give-access-dialog.tsx";

const person = {
  userId: "user_bruno",
  name: "Bruno",
  email: "bruno@acme.test",
  photoVersion: null,
  role: "member" as const,
  canCreateAgents: false,
  allowedToCreateAgents: false,
};

// fails if: a chosen role is not sent, the role remains enabled while saving, or its explanatory text is missing
it.each(["reader", "maintainer"] as const)("gives the chosen %s role and waits for the request", async (role) => {
  const calls: unknown[] = [];
  const reply = Promise.withResolvers<string | null>();
  render(
    <GiveAccessDialog
      open
      onClose={() => calls.push("closed")}
      collectionName="Docs"
      people={[person]}
      withAccess={[]}
      onGive={(id, chosen) => {
        calls.push([id, chosen]);
        return reply.promise;
      }}
    />,
  );
  expect(
    screen.getByText("Maintainers can edit the name and description and manage access to this Collection."),
  ).toBeVisible();
  const select = screen.getByRole("combobox", { name: "Access role" });
  expect(select).toHaveValue("reader");
  fireEvent.change(select, { target: { value: role } });
  fireEvent.click(screen.getByRole("checkbox", { name: /Bruno/ }));
  fireEvent.click(screen.getByRole("button", { name: "Give access" }));
  expect(select).toBeDisabled();
  expect(calls).toEqual([["user_bruno", role]]);
  reply.resolve(null);
  await waitFor(() => expect(calls).toEqual([["user_bruno", role], "closed"]));
});
// fails if: reopening a canceled dialog silently reuses Maintainer instead of the Reader default
it("cancel resets the role before reopening", async () => {
  const roles: string[] = [];
  function Harness() {
    const [open, setOpen] = useState(true);
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          Open
        </button>
        <GiveAccessDialog
          open={open}
          onClose={() => setOpen(false)}
          collectionName="Docs"
          people={[person]}
          withAccess={[]}
          onGive={async (_id, role) => {
            roles.push(role);
            return null;
          }}
        />
      </>
    );
  }
  render(<Harness />);
  fireEvent.change(screen.getByRole("combobox", { name: "Access role" }), { target: { value: "maintainer" } });
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "Open" }));
  expect(await screen.findByRole("combobox", { name: "Access role" })).toHaveValue("reader");
  fireEvent.click(screen.getByRole("checkbox", { name: /Bruno/ }));
  fireEvent.click(screen.getByRole("button", { name: "Give access" }));
  await waitFor(() => expect(roles).toEqual(["reader"]));
});

// fails if: a Manager, who reads only the Collections they are granted (ADR-0107), cannot be given access, or an Owner,
// who reads all of them, is offered
it("offers members and Managers, not Owners", () => {
  render(
    <GiveAccessDialog
      open
      onClose={() => undefined}
      collectionName="Docs"
      people={[
        person,
        { ...person, userId: "user_mia", name: "Mia", role: "manager" },
        { ...person, userId: "user_ada", name: "Ada", role: "owner" },
      ]}
      withAccess={[]}
      onGive={async () => null}
    />,
  );

  expect(screen.getAllByRole("checkbox")).toHaveLength(2);
  expect(screen.getByRole("checkbox", { name: /Mia/ })).toBeVisible();
  expect(screen.queryByRole("checkbox", { name: /Ada/ })).toBeNull();
});

// fails if: Give access lists a person with a photo by their initials, or one without by an image (ADR-0137)
it("lists each person with their photo, and the initials without one", async () => {
  portraitImages();
  render(
    <GiveAccessDialog
      open
      onClose={() => undefined}
      collectionName="Docs"
      people={[person, { ...person, userId: "user_mia", name: "Mia Reis", photoVersion: "7" }]}
      withAccess={[]}
      onGive={async () => null}
    />,
  );

  const mia = screen.getByRole("checkbox", { name: /Mia/ }).closest("label");
  if (!mia) throw new Error("Mia's option has no label");
  expect(await within(mia).findByRole("presentation")).toHaveAttribute("src", "/api/people/user_mia/photo?v=7");
  const bruno = screen.getByRole("checkbox", { name: /Bruno/ }).closest("label");
  expect(bruno).toHaveTextContent("BR");
  expect(bruno?.querySelector("img")).toBeNull();
});
