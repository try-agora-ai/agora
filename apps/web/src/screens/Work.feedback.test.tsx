import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { NO_ROOMS, renderApp, SIGNED_IN } from "../testing/render-app.tsx";

// #1232: "Send feedback" in the profile menu, to the Agora team.

const AVAILABLE = { status: 200, body: { available: true } };

async function openMenu() {
  expect(await screen.findByRole("list", { name: "Rooms" })).toBeInTheDocument();
  // Radix opens on Enter from the keyboard; jsdom has no pointer events for the mouse path.
  fireEvent.keyDown(screen.getByRole("button", { name: "Ada Lovelace" }), { key: "Enter" });
  return screen.findByRole("menu", { name: "Ada Lovelace" });
}

async function openDialog() {
  fireEvent.click(within(await openMenu()).getByRole("menuitem", { name: "Send feedback" }));
  return screen.findByRole("dialog", { name: "Send feedback" });
}

// fails if: the item shows where the API takes no feedback
it("without the team's address, the profile menu offers no Send feedback", async () => {
  renderApp({ "/api/me": SIGNED_IN, "/api/rooms": NO_ROOMS });

  const menu = await openMenu();

  expect(within(menu).queryByRole("menuitem", { name: "Send feedback" })).toBeNull();
});

// fails if: the dialog does not send the kind, the trimmed text, the screen and the version, or does not confirm
it("sends the kind, the text, the screen and the version, and confirms", async () => {
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/feedback": AVAILABLE,
      "POST /api/feedback": { status: 204, body: null },
    },
    "/settings",
  );
  const dialog = await openDialog();

  fireEvent.click(within(dialog).getByRole("radio", { name: "Idea" }));
  fireEvent.change(within(dialog).getByRole("textbox", { name: "Feedback" }), {
    target: { value: "  Dark mode, please.  " },
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "Send" }));

  expect(await within(dialog).findByText("Thanks! The Agora team got your feedback.")).toBeVisible();
  expect(api.bodies).toEqual([
    { kind: "idea", text: "Dark mode, please.", screen: "/settings", appVersion: import.meta.env.VITE_APP_VERSION },
  ]);
  expect(within(dialog).queryByRole("textbox")).toBeNull();
  // The footer's Close; the X in the corner is named Close too. Without it the click lands on the dialog and it stays.
  const closes = within(dialog).getAllByRole("button", { name: "Close" });
  fireEvent.click(closes.find((button) => button.dataset.slot !== "dialog-close") ?? dialog);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

// fails if: an empty text is sent, or the API's refusal is not shown with the text kept for another try
it("refuses an empty text in the dialog and shows the API's refusal, keeping the text", async () => {
  const { api } = renderApp({
    "/api/me": SIGNED_IN,
    "/api/rooms": NO_ROOMS,
    "/api/feedback": AVAILABLE,
    "POST /api/feedback": {
      status: 429,
      body: {
        type: "about:blank",
        title: "Too much feedback",
        status: 429,
        code: "rate_limited",
        detail: "You sent a lot of feedback in the last hour. Wait a little before sending more.",
      },
    },
  });
  const dialog = await openDialog();

  fireEvent.click(within(dialog).getByRole("button", { name: "Send" }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Write your feedback.");
  expect(api.bodies).toEqual([]);

  const field = within(dialog).getByRole("textbox", { name: "Feedback" });
  fireEvent.change(field, { target: { value: "It broke." } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Send" }));

  expect(
    await within(dialog).findByText("You sent a lot of feedback in the last hour. Wait a little before sending more."),
  ).toBeVisible();
  expect(field).toHaveValue("It broke.");
  expect(api.bodies).toHaveLength(1);
});
