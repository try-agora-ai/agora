import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { CreateWorkspace } from "./CreateWorkspace.tsx";

// fails if: the first access loses the brand page, the welcome, or the word on its first Room, General
it("welcomes the person on the brand page and says it starts with General", () => {
  render(<CreateWorkspace userName="Ana Souza" onCreate={async () => null} />);

  expect(screen.getByRole("heading", { level: 1, name: "Agora" })).toBeVisible();
  expect(screen.getByRole("heading", { level: 2, name: "Create workspace" })).toBeVisible();
  expect(
    screen.getByText("Welcome, Ana Souza. Your workspace brings together your team, its Rooms and its agents."),
  ).toBeVisible();
  expect(screen.getByText("Your workspace starts with General, a Room for everyone you invite.")).toBeVisible();
});

// fails if: an account from the email link, which has no name yet (#1080), is welcomed with a dangling comma
it("an account without a name is welcomed without one", () => {
  render(<CreateWorkspace userName="" onCreate={async () => null} />);

  expect(
    screen.getByText("Welcome. Your workspace brings together your team, its Rooms and its agents."),
  ).toBeVisible();
});

// fails if: Create workspace can be pressed twice while the first request is on its way, or shows no spinner
it("while the workspace is being created, the button waits and says so", async () => {
  let answer: (message: string | null) => void = () => undefined;
  render(<CreateWorkspace userName="Ana Souza" onCreate={() => new Promise((resolve) => (answer = resolve))} />);

  fireEvent.change(screen.getByRole("textbox", { name: "Workspace name" }), { target: { value: "Acme" } });
  fireEvent.click(screen.getByRole("button", { name: "Create workspace" }));

  const button = await screen.findByRole("button", { name: "Create workspace" });
  expect(button).toBeDisabled();
  expect(button).toHaveAttribute("aria-busy", "true");
  // The spinner is aria-hidden: the button's aria-busy is what assistive technology hears.
  expect(within(button).getByRole("status", { hidden: true })).toBeInTheDocument();
  answer("Couldn't reach Agora. Check your connection and try again.");
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Couldn't reach Agora. Check your connection and try again.",
  );
  const idle = screen.getByRole("button", { name: "Create workspace" });
  expect(idle).not.toHaveAttribute("aria-busy", "true");
  expect(within(idle).queryByRole("status", { hidden: true })).toBeNull();
});

// fails if: the message about the last name stays on the screen while a corrected name is being created
it("a corrected name clears the last message while the workspace is being created", async () => {
  render(<CreateWorkspace userName="Ana Souza" onCreate={() => new Promise(() => undefined)} />);
  fireEvent.click(screen.getByRole("button", { name: "Create workspace" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Enter a name for the workspace.");

  fireEvent.change(screen.getByRole("textbox", { name: "Workspace name" }), { target: { value: "Acme" } });
  fireEvent.click(screen.getByRole("button", { name: "Create workspace" }));

  expect(await screen.findByRole("button", { name: "Create workspace" })).toHaveAttribute("aria-busy", "true");
  expect(screen.queryByRole("alert")).toBeNull();
});
