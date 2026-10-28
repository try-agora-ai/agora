import { fireEvent, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { NO_EVENTS, ROOM_A, ROOMS, renderApp, roomDetail, SIGNED_IN } from "../testing/render-app.tsx";

const IN_ROOM_A = {
  "/api/me": SIGNED_IN,
  "/api/rooms": ROOMS,
  [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
  [`/api/rooms/${ROOM_A.id}/events`]: NO_EVENTS,
};

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * The Tab order of the page: with no positive `tabindex` (asserted below), it is the document order of the elements
 * that take the focus. jsdom does not move the focus on Tab, so the test reads the order the browser follows.
 */
const tabOrder = () => [...document.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.tabIndex >= 0);

// fails if: the link is not the first Tab stop, comes after the sidebar or the composer, or leaves the focus where it was
it("Skip to conversation is the first Tab stop, reached back from the composer, and puts the focus on the conversation", async () => {
  renderApp(IN_ROOM_A, `/rooms/${ROOM_A.id}`);
  const conversation = await screen.findByRole("log", { name: "Conversation" });
  const composer = screen.getByRole("combobox", { name: "Message" });
  const link = screen.getByRole("link", { name: "Skip to conversation" });

  // #108: opening a Room puts the focus in the composer, and the link does not take it away.
  expect(composer).toHaveFocus();

  const order = tabOrder();
  expect(order.filter((el) => el.tabIndex > 0)).toEqual([]);
  // From the top of the page, the first Tab.
  expect(order[0]).toBe(link);
  const sidebar = document.querySelector('[data-slot="sidebar"]');
  const firstInSidebar = order.findIndex((el) => sidebar?.contains(el));
  expect(firstInSidebar).toBe(1);
  expect(order.indexOf(composer)).toBeGreaterThan(firstInSidebar);

  // From the composer, Shift+Tab goes back one stop at a time; every stop takes the focus, and the last one is the link.
  for (const stop of order.slice(0, order.indexOf(composer)).reverse()) {
    stop.focus();
    expect(stop).toHaveFocus();
  }
  expect(link).toHaveFocus();

  // Enter on a focused link is a click: jsdom does not turn the key into one, the browser does.
  fireEvent.click(link);

  expect(conversation).toHaveFocus();
});
