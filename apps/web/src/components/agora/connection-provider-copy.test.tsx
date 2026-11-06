import { render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import type { Connection } from "@/lib/connections.ts";
import { AddConnectionDialog } from "./add-connection-dialog.tsx";
import { ConnectDialog } from "./connect-dialog.tsx";

const noop = () => undefined;
const connection: Connection = {
  id: "connection_0199e5c2-7f3a-7b4c-8d5e-6f708192a5c1",
  kind: "google_drive",
  name: "Google Drive",
  state: "authorized",
  connectedBy: { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a5d1", name: "Ana Lima" },
  connectedAt: "2026-10-03T12:00:00.000Z",
  account: { id: "google-account", name: "Ana Lima", email: "ana@example.invalid" },
};

// fails if: the catalog abbreviates Google Drive in its description (#906)
it("the connection catalog names Google Drive in full in its description", () => {
  render(
    <AddConnectionDialog
      choices={[{ kind: "google_drive", connection: undefined, ready: false }]}
      onClose={noop}
      onAuthorize={noop}
      onOpenConnection={noop}
      onOpenFiles={noop}
    />,
  );
  const provider = screen.getByRole("listitem", { name: "Google Drive" });
  expect(within(provider).getByText("Docs, Sheets, Slides and files in Google Drive and shared drives.")).toBeVisible();
});

// fails if: connecting or reconnecting abbreviates the Google Drive product name in the explanatory copy (#906)
it.each([
  {
    target: { kind: "connect", provider: "google_drive" },
    title: "Connect Google Drive",
    text: "Google asks you to allow read-only access to Google Drive. Back here, you choose the folders and shared drives to sync.",
  },
  {
    target: { kind: "reconnect", connection },
    title: "Reconnect Google Drive",
    text: "ana@example.invalid connected it. Signing in with the same account keeps what it can see in Google Drive.",
  },
] as const)("$title names Google Drive in full in its explanation", ({ target, title, text }) => {
  render(<ConnectDialog target={target} onClose={noop} onContinue={async () => null} />);
  expect(within(screen.getByRole("dialog", { name: title })).getByText(text)).toBeVisible();
});
