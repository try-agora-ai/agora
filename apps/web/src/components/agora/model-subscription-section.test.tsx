import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { ModelSubscriptionSection } from "./model-subscription-section.tsx";

// #1166: Manage → Models → the workspace's ChatGPT subscription, connected by device code.

const PATH = "/api/models/subscriptions/openai-codex";
const notConnected = { provider: "openai-codex", state: "not_connected" };
const connected = (valid = true) => ({
  provider: "openai-codex",
  state: "connected",
  account: { id: "chatgpt-ada", email: "ada@acme.test" },
  connectedAt: "2026-01-01T00:00:00.000Z",
  valid,
});
const notFound = { type: "about:blank", title: "Not found", status: 404, code: "not_found" };

function renderSection(routes: Parameters<typeof fakeApiFetch>[0]) {
  const api = fakeApiFetch(routes);
  render(
    <ModelSubscriptionSection
      client={createApiClient({ fetch: api.fetch })}
      failureText={(failure) => `Failed: ${failure}`}
      onSignedOut={() => undefined}
    />,
  );
  return api;
}

afterEach(() => {
  vi.useRealTimers();
});

// fails if: the section shows for someone the API has no subscription for (the feature off, or not an Owner)
it("shows nothing when the API answers 404", async () => {
  const api = renderSection({ [PATH]: { status: 404, body: notFound } });

  await waitFor(() => expect(api.requests).toHaveLength(1));
  expect(screen.queryByRole("region", { name: "ChatGPT subscription" })).toBeNull();
});

// fails if: the Owner does not see the link and the code, or the page does not end connected with the account
it("connecting shows the sign-in page and the code, and ends connected", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  renderSection({
    [PATH]: { status: 200, body: notConnected },
    [`POST ${PATH}/connect`]: {
      status: 201,
      body: {
        verificationUri: "https://auth.openai.test/codex/device",
        userCode: "ABCD-1234",
        intervalSeconds: 5,
        expiresAt: "2026-01-01T00:15:00.000Z",
      },
    },
    [`POST ${PATH}/poll`]: [
      { status: 200, body: { status: "pending" } },
      { status: 200, body: { status: "connected", subscription: connected() } },
    ],
  });

  fireEvent.click(await screen.findByRole("button", { name: "Connect" }));

  expect(await screen.findByText("ABCD-1234")).toBeVisible();
  expect(screen.getByRole("link", { name: "the ChatGPT sign-in page" })).toHaveAttribute(
    "href",
    "https://auth.openai.test/codex/device",
  );
  expect(screen.getByRole("status")).toHaveTextContent("Waiting for you to approve.");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  expect(await screen.findByText(/Connected as ada@acme\.test/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Disconnect" })).toBeEnabled();
});

// fails if: a refused sign-in leaves the page waiting, or says nothing
it("a refused sign-in says so and offers to connect again", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  renderSection({
    [PATH]: { status: 200, body: notConnected },
    [`POST ${PATH}/connect`]: {
      status: 201,
      body: {
        verificationUri: "https://auth.openai.test/codex/device",
        userCode: "ABCD-1234",
        intervalSeconds: 5,
        expiresAt: "2026-01-01T00:15:00.000Z",
      },
    },
    [`POST ${PATH}/poll`]: { status: 200, body: { status: "denied" } },
  });

  fireEvent.click(await screen.findByRole("button", { name: "Connect" }));
  await screen.findByText("ABCD-1234");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });

  expect(await screen.findByRole("alert")).toHaveTextContent("The sign-in was refused.");
  expect(screen.getByRole("button", { name: "Connect" })).toBeEnabled();
});

// fails if: a subscription ChatGPT stopped taking shows as fine, or disconnecting does not go back to "Connect"
it("an invalid subscription says so, and disconnecting goes back to Connect", async () => {
  const api = renderSection({
    [PATH]: { status: 200, body: connected(false) },
    [`DELETE ${PATH}`]: { status: 204, body: null },
  });

  expect(await screen.findByRole("alert")).toHaveTextContent("ChatGPT stopped accepting this subscription.");
  fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));

  expect(await screen.findByRole("button", { name: "Connect" })).toBeEnabled();
  expect(api.requests.at(-1)).toBe(`DELETE ${PATH}`);
});

// fails if: the sign-in down is silent when connecting
it("the sign-in down is said when connecting", async () => {
  renderSection({
    [PATH]: { status: 200, body: notConnected },
    [`POST ${PATH}/connect`]: {
      status: 503,
      body: {
        type: "about:blank",
        title: "The sign-in is unavailable",
        status: 503,
        code: "provider_unavailable",
        detail: "The subscription's sign-in could not be reached. Try again in a moment.",
      },
    },
  });

  fireEvent.click(await screen.findByRole("button", { name: "Connect" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("could not be reached");
});

const deviceCode = {
  status: 201,
  body: {
    verificationUri: "https://auth.openai.test/codex/device",
    userCode: "ABCD-1234",
    intervalSeconds: 5,
    expiresAt: "2026-01-01T00:15:00.000Z",
  },
};
const problemOf = (status: number, code: string) => ({
  status,
  body: { type: "about:blank", title: "Problem", status, code, detail: `The ${code}.` },
});

// fails if: losing access while waiting (the feature turned off) leaves the section with Connect
it("a 404 while waiting removes the section", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  renderSection({
    [PATH]: { status: 200, body: notConnected },
    [`POST ${PATH}/connect`]: deviceCode,
    [`POST ${PATH}/poll`]: problemOf(404, "not_found"),
  });

  fireEvent.click(await screen.findByRole("button", { name: "Connect" }));
  await screen.findByText("ABCD-1234");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });

  await waitFor(() => expect(screen.queryByRole("region", { name: "ChatGPT subscription" })).toBeNull());
});

// fails if: another tab finishing the sign-in leaves this one on Connect instead of reading the subscription again
it("a 409 while waiting reads the subscription again and shows it connected", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  renderSection({
    [PATH]: [
      { status: 200, body: notConnected },
      { status: 200, body: connected() },
    ],
    [`POST ${PATH}/connect`]: deviceCode,
    [`POST ${PATH}/poll`]: problemOf(409, "subscription_not_connecting"),
  });

  fireEvent.click(await screen.findByRole("button", { name: "Connect" }));
  await screen.findByText("ABCD-1234");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });

  expect(await screen.findByText(/Connected as ada@acme\.test/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Disconnect" })).toBeEnabled();
});

// fails if: a 404 to Connect leaves the section on the page
it("a 404 to Connect removes the section", async () => {
  renderSection({
    [PATH]: { status: 200, body: notConnected },
    [`POST ${PATH}/connect`]: problemOf(404, "not_found"),
  });

  fireEvent.click(await screen.findByRole("button", { name: "Connect" }));

  await waitFor(() => expect(screen.queryByRole("region", { name: "ChatGPT subscription" })).toBeNull());
});

// fails if: a failed first reading hides the section and its error, with no way to read again
it("a failed reading says so and reads again on Try again", async () => {
  renderSection({
    [PATH]: [problemOf(503, "provider_unavailable"), { status: 200, body: notConnected }],
  });

  expect(await screen.findByRole("alert")).toHaveTextContent("Failed: unavailable");
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));

  expect(await screen.findByRole("button", { name: "Connect" })).toBeEnabled();
});

// fails if: the code's end shows without its time, when it lasts 15 minutes
it("the code's end shows its time", async () => {
  renderSection({ [PATH]: { status: 200, body: notConnected }, [`POST ${PATH}/connect`]: deviceCode });

  fireEvent.click(await screen.findByRole("button", { name: "Connect" }));

  expect(await screen.findByRole("status")).toHaveTextContent(/The code works until .*\d{1,2}:\d{2}/);
});

// fails if: the reading again after a 409 fails silently and leaves the page on an attempt that ended
it("a failed reading again after a 409 says so and offers Try again", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  renderSection({
    [PATH]: [
      { status: 200, body: notConnected },
      problemOf(503, "provider_unavailable"),
      { status: 200, body: connected() },
    ],
    [`POST ${PATH}/connect`]: deviceCode,
    [`POST ${PATH}/poll`]: problemOf(409, "subscription_not_connecting"),
  });

  fireEvent.click(await screen.findByRole("button", { name: "Connect" }));
  await screen.findByText("ABCD-1234");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });

  expect(await screen.findByRole("alert")).toHaveTextContent("Failed: unavailable");
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText(/Connected as ada@acme\.test/)).toBeVisible();
});
