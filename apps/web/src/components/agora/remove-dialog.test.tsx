import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { collectionOutcomeOf, RemoveDialog, type RemoveOutcome, sourceOutcomeOf } from "./remove-dialog.tsx";

const failureText = (failure: string) => `failed: ${failure}`;

/** A removal whose answer the test gives when it wants, so the dialog is seen while it is on its way. */
function held() {
  let answer: (outcome: RemoveOutcome) => void = () => undefined;
  const removal = new Promise<RemoveOutcome>((resolve) => {
    answer = resolve;
  });
  return { removal, answer };
}

function renderDialog(target: "collection" | "file" | "connection", onRemove: () => Promise<RemoveOutcome>) {
  const closed: string[] = [];
  const props = { target, onClose: () => closed.push("closed"), onRemove };
  const view = render(<RemoveDialog {...props} name="Product docs" />);
  const reopen = () => view.rerender(<RemoveDialog {...props} name="Product docs" />);
  const shut = () => view.rerender(<RemoveDialog {...props} name={null} />);
  return { closed, reopen, shut };
}

const alert = () => screen.getByRole("alertdialog", { name: "Remove Product docs?" });

// fails if: the removal on its way does not say so, leaves its button available, or the Alert opens with an error
it("asks with Remove, and says Removing while the removal is on its way", async () => {
  const { removal, answer } = held();
  const { closed } = renderDialog("collection", () => removal);

  expect(alert()).toHaveTextContent(
    "Nobody can use it anymore, and its access list is cleared. What it picked stays in the Connections. This can't be undone.",
  );
  expect(within(alert()).queryByRole("alert")).toBeNull();
  const button = within(alert()).getByRole("button", { name: "Remove" });
  // The spinner turns only while the removal is on its way.
  const spinner = () => button.querySelector('[data-slot="spinner"]');
  expect(spinner()).toBeNull();
  fireEvent.click(button);

  expect(within(alert()).getByRole("status")).toHaveTextContent("Removing Product docs…");
  expect(within(alert()).getByRole("button", { name: "Removing…" })).toBeDisabled();
  expect(spinner()).not.toBeNull();
  answer({ kind: "removed" });
  await waitFor(() => expect(closed).toEqual(["closed"]));
});

// fails if: a refused Collection keeps the sentence about what it picked, or the refusal does not count its Rooms
it("a Collection in 1 Room is refused in its words, and the Alert reads anew once opened again", async () => {
  const { closed, shut, reopen } = renderDialog("collection", async () => ({
    kind: "in-use",
    roomCount: 1,
    collectionCount: null,
  }));
  fireEvent.click(within(alert()).getByRole("button", { name: "Remove" }));

  expect(await within(alert()).findByRole("alert")).toHaveTextContent(
    "Product docs is in 1 Room, so it wasn't removed. Take it out of these Rooms first, then try again.",
  );
  expect(alert()).toHaveTextContent("Nobody can use it anymore, and its access list is cleared. This can't be undone.");
  expect(alert()).not.toHaveTextContent("What it picked stays in the Connections.");
  const [close] = within(alert()).getAllByRole("button", { name: "Close" });
  if (close) fireEvent.click(close);
  expect(closed).toEqual(["closed"]);

  shut();
  reopen();
  expect(within(alert()).queryByRole("alert")).toBeNull();
  expect(within(alert()).getByRole("button", { name: "Remove" })).toBeVisible();
});

// fails if: the refusal of a file or a Connection miscounts its Collections and Rooms, or changes its description
it.each([
  [
    { roomCount: 1, collectionCount: 1 },
    "Product docs feeds 1 Collection used in 1 Room, so it wasn't removed. Take that Collection out of the Room first, then try again.",
  ],
  [
    { roomCount: 3, collectionCount: 2 },
    "Product docs feeds 2 Collections used in 3 Rooms, so it wasn't removed. Take those Collections out of the Rooms first, then try again.",
  ],
  [
    { roomCount: null, collectionCount: null },
    "Product docs feeds Collections used in Rooms, so it wasn't removed. Take those Collections out of the Rooms first, then try again.",
  ],
])("a file in use %j is refused with how many use it", async (counts, refusal) => {
  renderDialog("file", async () => ({ kind: "in-use", ...counts }));
  fireEvent.click(within(alert()).getByRole("button", { name: "Remove" }));

  expect(await within(alert()).findByRole("alert")).toHaveTextContent(refusal);
  expect(alert()).toHaveTextContent(
    "Agents stop finding it, and their citations of it show it as deleted. This can't be undone.",
  );
});

// fails if: removing a Connection does not say its sync stops
it("removing a Connection says its sync stops", () => {
  renderDialog("connection", async () => ({ kind: "removed" }));

  expect(alert()).toHaveTextContent(
    "Its sync stops, agents stop finding what it synced, and their citations of it show it as deleted. This can't be undone.",
  );
});

// fails if: a failed removal hides why, or takes the action away instead of leaving it to try again
it("a failed removal says why and keeps Remove to try again", async () => {
  renderDialog("collection", async () => ({ kind: "failed", message: "The Library is unavailable." }));
  fireEvent.click(within(alert()).getByRole("button", { name: "Remove" }));

  expect(await within(alert()).findByRole("alert")).toHaveTextContent("The Library is unavailable.");
  expect(within(alert()).getByRole("button", { name: "Remove" })).toBeEnabled();
  expect(within(alert()).getByRole("button", { name: "Cancel" })).toBeVisible();
});

// fails if: an answer of the API is shown as another one, or a session that ended is not left to the page
it("each answer to removing a Collection becomes what the dialog shows", () => {
  expect(collectionOutcomeOf({ ok: true, value: null }, failureText)).toEqual({ kind: "removed" });
  expect(collectionOutcomeOf({ ok: false, failure: "in_use", roomCount: 2, agentCount: null }, failureText)).toEqual({
    kind: "in-use",
    roomCount: 2,
    collectionCount: null,
    agentCount: null,
  });
  expect(
    collectionOutcomeOf(
      { ok: false, failure: "refused", code: "collection_in_use", message: "Not yours to remove." },
      failureText,
    ),
  ).toEqual({ kind: "failed", message: "Not yours to remove." });
  expect(collectionOutcomeOf({ ok: false, failure: "unauthenticated" }, failureText)).toBeNull();
  expect(collectionOutcomeOf({ ok: false, failure: "unreachable" }, failureText)).toEqual({
    kind: "failed",
    message: "failed: unreachable",
  });
});

// fails if: an answer of the API is shown as another one, or a session that ended is not left to the page
it("each answer to removing a file or a Connection becomes what the dialog shows", () => {
  expect(sourceOutcomeOf({ ok: true, value: null }, failureText)).toEqual({ kind: "removed" });
  expect(sourceOutcomeOf({ ok: false, failure: "in_use", roomCount: 3, collectionCount: 2 }, failureText)).toEqual({
    kind: "in-use",
    roomCount: 3,
    collectionCount: 2,
  });
  expect(
    sourceOutcomeOf(
      { ok: false, failure: "refused", code: "collection_in_use", message: "Not yours to remove." },
      failureText,
    ),
  ).toEqual({ kind: "failed", message: "Not yours to remove." });
  expect(sourceOutcomeOf({ ok: false, failure: "unauthenticated" }, failureText)).toBeNull();
  expect(sourceOutcomeOf({ ok: false, failure: "unavailable" }, failureText)).toEqual({
    kind: "failed",
    message: "failed: unavailable",
  });
});
