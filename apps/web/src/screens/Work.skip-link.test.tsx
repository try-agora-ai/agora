import { fireEvent, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { NO_EVENTS, ROOM_A, ROOMS, renderApp, roomDetail, SIGNED_IN } from "../testing/render-app.tsx";

const IN_ROOM_A = {
  "/api/me": SIGNED_IN,
  "/api/rooms": ROOMS,
  [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
  [`/api/rooms/${ROOM_A.id}/events`]: NO_EVENTS,
};

/** Where the first Tab of the page lands: the first element in the Tab order, by document order. */
const firstTabStop = () =>
  document.querySelector<HTMLElement>(
    'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select, [tabindex]:not([tabindex="-1"])',
  );

// fails if: the first Tab lands on the sidebar instead of the link, or the link leaves the focus where it was
it("the first Tab reaches Skip to conversation, and following it puts the focus on the conversation", async () => {
  renderApp(IN_ROOM_A, `/rooms/${ROOM_A.id}`);
  const conversation = await screen.findByRole("log", { name: "Conversation" });

  expect(firstTabStop()).toHaveAccessibleName("Skip to conversation");
  const link = screen.getByRole("link", { name: "Skip to conversation" });
  expect(firstTabStop()).toBe(link);

  link.focus();
  // Enter on a focused link is a click: jsdom does not turn the key into one, the browser does.
  fireEvent.click(link);

  expect(conversation).toHaveFocus();
});
