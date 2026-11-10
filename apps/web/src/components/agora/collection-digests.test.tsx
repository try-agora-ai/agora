import { CollectionDigestResponse } from "@agora/contracts";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { CollectionDigests } from "./collection-digests.tsx";

const id = "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a4c1";
const path = `/api/memory-propagation/collections/${id}/digests`;
const response = CollectionDigestResponse.parse({
  digests: [
    {
      weekStart: "2026-11-09T00:00:00.000Z",
      entries: [
        {
          kind: "added",
          versionId: "memoryversion_0199e5c2-7f3a-7b4c-8d5e-6f708192a4c2",
          memory: {
            derivativeId: "memoryderivative_0199e5c2-7f3a-7b4c-8d5e-6f708192a4c3",
            versionId: "memoryversion_0199e5c2-7f3a-7b4c-8d5e-6f708192a4c2",
            collectionId: id,
            roomId: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a4c4",
            memoryId: "memory_0199e5c2-7f3a-7b4c-8d5e-6f708192a4c5",
            memoryVersionId: "memory_0199e5c2-7f3a-7b4c-8d5e-6f708192a4c5",
            statement: "We launch the beta on 10 January",
            rationale: null,
            operationAuthor: "system",
            sources: [
              {
                seq: 4,
                at: "2026-11-10T12:00:00.000Z",
                authorType: "user",
                authorId: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a4c6",
              },
            ],
          },
        },
        { kind: "withdrawn", versionId: "memoryversion_0199e5c2-7f3a-7b4c-8d5e-6f708192a4c7", memory: null },
      ],
    },
  ],
});

// fails if: a weekly change hides its sources or repeats the content of a withdrawn decision
it("shows weekly changes, source dates and a content-free withdrawal", async () => {
  const api = fakeApiFetch({ [path]: { status: 200, body: response } });
  const open = vi.fn();
  render(
    <CollectionDigests
      client={createApiClient({ fetch: api.fetch })}
      collectionId={id}
      onSignedOut={vi.fn()}
      failureText={() => "Could not load changes"}
      onOpenRoom={open}
    />,
  );
  expect(await screen.findByText("We launch the beta on 10 January")).toBeVisible();
  expect(screen.getByText("Decision withdrawn")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /Source #4/ }));
  expect(open).toHaveBeenCalledWith("room_0199e5c2-7f3a-7b4c-8d5e-6f708192a4c4");
  expect(screen.queryByRole("button", { name: /Approve/ })).not.toBeInTheDocument();
});

// fails if: a failed reauthorization keeps a cached decision visible or a later empty response keeps old rows
it("drops cached content before refresh and supports retry to an empty authorized week", async () => {
  const api = fakeApiFetch({
    [path]: [{ status: 200, body: response }, new Error("Connection lost"), { status: 200, body: { digests: [] } }],
  });
  render(
    <CollectionDigests
      client={createApiClient({ fetch: api.fetch })}
      collectionId={id}
      onSignedOut={vi.fn()}
      failureText={() => "Could not load changes"}
      onOpenRoom={vi.fn()}
    />,
  );
  expect(await screen.findByText("We launch the beta on 10 January")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  expect(await screen.findByText("Could not load changes")).toBeVisible();
  expect(screen.queryByText("We launch the beta on 10 January")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("No weekly changes")).toBeVisible();
});

// fails if: an expired session leaves an old digest onscreen instead of returning to sign-in
it("hands an expired session back to sign-in", async () => {
  const reply = Promise.withResolvers<{ status: number; body: unknown }>();
  const api = fakeApiFetch({ [path]: reply.promise });
  const signedOut = vi.fn();
  render(
    <CollectionDigests
      client={createApiClient({ fetch: api.fetch })}
      collectionId={id}
      onSignedOut={signedOut}
      failureText={() => "Could not load changes"}
      onOpenRoom={vi.fn()}
    />,
  );
  await act(async () => reply.resolve({ status: 401, body: {} }));
  expect(signedOut).toHaveBeenCalledOnce();
  expect(screen.queryByText("We launch the beta on 10 January")).not.toBeInTheDocument();
});
