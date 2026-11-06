import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { expect, it } from "vitest";
import { GiveAccessDialog } from "./give-access-dialog.tsx";

const person = {
  userId: "user_bruno",
  name: "Bruno",
  email: "bruno@acme.test",
  role: "member" as const,
  canCreateAgents: false,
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
