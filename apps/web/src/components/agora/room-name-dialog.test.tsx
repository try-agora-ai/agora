import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { RoomNameDialog } from "./room-name-dialog.tsx";

// #900: the same dialog for a Room's name and, by `field`, for what has its own words and limit.

function dialog(field?: Parameters<typeof RoomNameDialog>[0]["field"]) {
  const onSubmit = vi.fn(async () => null);
  render(
    <RoomNameDialog
      open
      onClose={vi.fn()}
      title="Name it"
      description="Say how."
      submitLabel="Save"
      submittingText="Saving…"
      initialName=""
      onSubmit={onSubmit}
      {...(field && { field })}
    />,
  );
  return onSubmit;
}
const save = () => fireEvent.click(screen.getByRole("button", { name: "Save" }));

it("a Room's dialog keeps a Room's words, limit and refusals", async () => {
  const onSubmit = dialog();
  const name = screen.getByRole("textbox", { name: "Name" });
  expect(name).toHaveAttribute("placeholder", "e.g. Product launch");
  expect(screen.getByText("Up to 80 characters.")).toBeVisible();
  save();
  expect((await screen.findByRole("alert")).textContent).toMatch(/name/i);
  expect((await screen.findByRole("alert")).textContent).not.toContain("Check the Room name.");
  fireEvent.change(name, { target: { value: "x".repeat(81) } });
  save();
  expect((await screen.findByRole("alert")).textContent).toContain("(81/80)");
  expect(onSubmit).not.toHaveBeenCalled();
});

it("a Room's dialog takes a good name as it is", async () => {
  const onSubmit = dialog();
  fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "Launch" } });
  save();
  await waitFor(() => expect(onSubmit).toHaveBeenCalledWith("Launch"));
  expect(screen.queryByRole("alert")).toBeNull();
});

// fails if: the field's limit gives way to a Room's, or the counter says it is over when it is at the limit
it("a field brings its own words, limit and rule; the counter joins a refusal only over the limit", async () => {
  const onSubmit = dialog({
    label: "Title",
    placeholder: "e.g. Notes",
    maxLength: 5,
    check: (name) => (name.includes("!") ? "No marks." : null),
  });
  const title = screen.getByRole("textbox", { name: "Title" });
  expect(title).toHaveAttribute("placeholder", "e.g. Notes");
  expect(screen.getByText("Up to 5 characters.")).toBeVisible();
  fireEvent.change(title, { target: { value: "abcd!" } });
  save();
  expect((await screen.findByRole("alert")).textContent).toBe("No marks.");
  fireEvent.change(title, { target: { value: "abcde!" } });
  save();
  expect((await screen.findByRole("alert")).textContent).toBe("No marks. (6/5)");
  expect(onSubmit).not.toHaveBeenCalled();
  fireEvent.change(title, { target: { value: "abc" } });
  save();
  expect(onSubmit).toHaveBeenCalledWith("abc");
});
