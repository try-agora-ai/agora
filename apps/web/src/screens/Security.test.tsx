import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { NO_ROOMS, renderApp, SIGNED_IN, sidebar } from "@/testing/render-app.tsx";
import { writes } from "@/testing/requests.ts";

const DOMAINS = "/api/security/domains";
const PATH = "/manage/security";
const PENDING_ID = "domain_01a149ef-68cc-745b-8e55-086b22242784";
const VERIFIED_ID = "domain_01a149ef-68cc-745b-8e55-086b22242785";
const NEW_ID = "domain_01a149ef-68cc-745b-8e55-086b22242786";

const domain = (id: string, name: string, verifiedAt: string | null) => ({
  id,
  domain: name,
  status: verifiedAt === null ? "pending" : "verified",
  txtRecord: `agora-domain-verification=token-of-${name}`,
  createdAt: "2026-11-01T12:00:00.000Z",
  verifiedAt,
});
const ACME_COM = domain(PENDING_ID, "acme.com", null);
const ACME_IO = domain(VERIFIED_ID, "acme.io", "2026-11-02T12:00:00.000Z");
const domains = (...list: unknown[]) => ({ status: 200, body: { domains: list } });
const refused = (status: number, code: string, title: string, detail?: string) => ({
  status,
  body: { type: "about:blank", title, status, code, ...(detail === undefined ? {} : { detail }) },
});
const UNAUTHENTICATED = refused(401, "unauthorized", "Sign in to continue");

const list = () => screen.findByRole("list", { name: "Domains" });
const rowOf = async (name: string) => within(await list()).getByRole("listitem", { name });

// fails if: Security is not in Manage's sidebar for an Owner, or a domain is shown without its state, or a pending one
// without the TXT record to add and the way to verify it
it("an Owner opens Security from Manage and sees each domain with its state", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/rooms/all": { status: 200, body: { rooms: [] } },
      [DOMAINS]: domains(ACME_COM, ACME_IO),
    },
    "/manage/rooms",
  );
  await screen.findByRole("heading", { level: 1, name: "All rooms" });

  fireEvent.click(within(sidebar()).getByRole("link", { name: "Security" }));

  expect(await screen.findByRole("heading", { level: 1, name: "Security" })).toBeVisible();
  expect(window.location.pathname).toBe(PATH);
  expect(screen.getByText("Verify the email domains of Acme.")).toBeVisible();
  const field = screen.getByRole("textbox", { name: "Domain" });
  expect(field).toHaveValue("");
  expect(field).toHaveAttribute("spellcheck", "false");
  const pending = await rowOf("acme.com");
  expect(pending).toHaveTextContent("Pending");
  expect(within(pending).getByRole("textbox", { name: "TXT record for acme.com" })).toHaveValue(
    "agora-domain-verification=token-of-acme.com",
  );
  const record = within(pending).getByRole("textbox", { name: "TXT record for acme.com" });
  fireEvent.focus(record);
  if (!(record instanceof HTMLInputElement)) throw new Error("the TXT record is not an input");
  expect([record.selectionStart, record.selectionEnd]).toEqual([0, 43]);
  expect(record).toHaveAccessibleDescription("Add this TXT record to the DNS of acme.com, then verify.");
  expect(within(pending).getByRole("button", { name: "Verify acme.com" })).toBeEnabled();
  const verified = await rowOf("acme.io");
  expect(verified).toHaveTextContent("Verified");
  expect(within(verified).queryByRole("textbox")).toBeNull();
  expect(within(verified).queryByRole("button", { name: /^Verify/ })).toBeNull();
  expect(within(verified).getByRole("button", { name: "Remove acme.io" })).toBeEnabled();
  expect(screen.queryByRole("alert")).toBeNull();
});

// fails if: a workspace without domains shows an empty list instead of saying there are none
it("a workspace without domains says so", async () => {
  renderApp({ "/api/me": SIGNED_IN, "/api/rooms": NO_ROOMS, [DOMAINS]: domains() }, PATH);

  expect(await screen.findByText("No domains yet.")).toBeVisible();
  expect(screen.queryByRole("list", { name: "Domains" })).toBeNull();
});

// fails if: adding does not send what was typed, keeps the field filled, or does not show the new domain pending
it("adding a domain sends it and shows it pending with its TXT record", async () => {
  const answer = Promise.withResolvers<{ status: number; body: unknown }>();
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      [DOMAINS]: domains(ACME_IO),
      [`POST ${DOMAINS}`]: answer.promise,
    },
    PATH,
  );
  await rowOf("acme.io");
  const field = screen.getByRole("textbox", { name: "Domain" });

  fireEvent.change(field, { target: { value: "acme.com.br" } });
  fireEvent.click(screen.getByRole("button", { name: "Add domain" }));

  await waitFor(() => expect(screen.getByRole("button", { name: "Add domain" })).toBeDisabled());
  await act(async () => answer.resolve({ status: 201, body: domain(NEW_ID, "acme.com.br", null) }));
  const added = await rowOf("acme.com.br");
  expect(added).toHaveTextContent("Pending");
  expect(within(added).getByRole("textbox", { name: "TXT record for acme.com.br" })).toBeVisible();
  expect(field).toHaveValue("");
  expect(writes(api.requests)).toEqual([`POST ${DOMAINS}`]);
  expect(api.bodies).toEqual([{ domain: "acme.com.br" }]);
});

// fails if: an empty field is sent
it("Add domain waits for a domain", async () => {
  const { api } = renderApp({ "/api/me": SIGNED_IN, "/api/rooms": NO_ROOMS, [DOMAINS]: domains() }, PATH);
  await screen.findByText("No domains yet.");

  fireEvent.change(screen.getByRole("textbox", { name: "Domain" }), { target: { value: "   " } });

  expect(screen.getByRole("button", { name: "Add domain" })).toBeDisabled();
  expect(writes(api.requests)).toEqual([]);
});

// fails if: a refused domain says nothing or not why, clears what was typed, or keeps the error after it is fixed
it.each([
  {
    name: "a personal email domain",
    reply: refused(
      422,
      "personal_domain",
      "The domain is of personal email",
      "domain: Personal email domains, such as gmail.com, cannot be verified. Use your company's domain.",
    ),
    says: "Personal email domains, such as gmail.com, cannot be verified. Use your company's domain.",
  },
  {
    name: "a domain another workspace verified",
    reply: refused(
      409,
      "domain_unavailable",
      "The domain is not available",
      "domain: Another workspace has already verified this domain.",
    ),
    says: "Another workspace has already verified this domain.",
  },
  {
    name: "something that is not a domain",
    reply: refused(400, "validation_failed", "Invalid request", "domain: Enter a domain such as acme.com."),
    says: "Enter a domain such as acme.com.",
  },
  { name: "the API is down", reply: { status: 503, body: {} }, says: "Agora couldn't load this." },
])("adding $name says why and keeps what was typed", async ({ reply, says }) => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      [DOMAINS]: domains(),
      [`POST ${DOMAINS}`]: [reply, { status: 201, body: domain(NEW_ID, "acme.com", null) }],
    },
    PATH,
  );
  await screen.findByText("No domains yet.");
  const field = screen.getByRole("textbox", { name: "Domain" });
  fireEvent.change(field, { target: { value: "gmail.com" } });

  fireEvent.click(screen.getByRole("button", { name: "Add domain" }));

  expect(await screen.findByRole("alert")).toHaveTextContent(says);
  expect(field).toHaveValue("gmail.com");
  fireEvent.change(field, { target: { value: "acme.com" } });
  fireEvent.click(screen.getByRole("button", { name: "Add domain" }));
  await rowOf("acme.com");
  expect(screen.queryByRole("alert")).toBeNull();
});

// fails if: Verify does not ask the API for that domain, or the row does not show it verified afterwards
it("Verify asks the API and shows the domain verified", async () => {
  const answer = Promise.withResolvers<{ status: number; body: unknown }>();
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      [DOMAINS]: domains(ACME_COM),
      [`POST ${DOMAINS}/${PENDING_ID}/verify`]: answer.promise,
    },
    PATH,
  );
  const row = await rowOf("acme.com");

  fireEvent.click(within(row).getByRole("button", { name: "Verify acme.com" }));

  await waitFor(() => expect(within(row).getByRole("button", { name: "Verify acme.com" })).toBeDisabled());
  expect(within(row).getByRole("button", { name: "Remove acme.com" })).toBeDisabled();
  await act(async () =>
    answer.resolve({ status: 200, body: { ...ACME_COM, status: "verified", verifiedAt: "2026-11-03T12:00:00.000Z" } }),
  );
  await waitFor(() => expect(row).toHaveTextContent("Verified"));
  expect(within(row).queryByRole("textbox")).toBeNull();
  expect(writes(api.requests)).toEqual([`POST ${DOMAINS}/${PENDING_ID}/verify`]);
});

// fails if: a verification that failed says nothing or not why, or leaves the domain shown as verified
it.each([
  {
    name: "the record is not found",
    reply: refused(
      422,
      "domain_not_verified",
      "The TXT record was not found",
      "The domain's DNS has no TXT record with this value yet. DNS changes can take a while to propagate.",
    ),
    says: "The domain's DNS has no TXT record with this value yet. DNS changes can take a while to propagate.",
  },
  {
    name: "the DNS did not answer",
    reply: refused(503, "dns_unavailable", "The DNS did not answer", "Try verifying again in a few minutes."),
    says: "Try verifying again in a few minutes.",
  },
  { name: "the API is down", reply: { status: 503, body: {} }, says: "Agora couldn't load this." },
  {
    name: "the API is down with a problem of its own",
    reply: refused(503, "internal_error", "Something broke", "Not for the person."),
    says: "Agora couldn't load this.",
  },
])("a verification that fails because $name says why in the row", async ({ reply, says }) => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      [DOMAINS]: domains(ACME_COM, ACME_IO),
      [`POST ${DOMAINS}/${PENDING_ID}/verify`]: [
        reply,
        { status: 200, body: { ...ACME_COM, status: "verified", verifiedAt: "2026-11-03T12:00:00.000Z" } },
      ],
    },
    PATH,
  );
  const row = await rowOf("acme.com");

  fireEvent.click(within(row).getByRole("button", { name: "Verify acme.com" }));

  expect(await within(row).findByRole("alert")).toHaveTextContent(says);
  expect(row).toHaveTextContent("Pending");
  expect(within(row).getByRole("button", { name: "Verify acme.com" })).toBeEnabled();
  expect(within(await rowOf("acme.io")).queryByRole("alert")).toBeNull();
  fireEvent.click(within(row).getByRole("button", { name: "Verify acme.com" }));
  await waitFor(() => expect(row).toHaveTextContent("Verified"));
  expect(within(row).queryByRole("alert")).toBeNull();
  expect(await rowOf("acme.io")).toHaveTextContent("Verified");
});

// fails if: Remove does not ask the API for that domain, or the domain stays listed
it("Remove takes the domain out of the list", async () => {
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      [DOMAINS]: domains(ACME_COM, ACME_IO),
      [`DELETE ${DOMAINS}/${VERIFIED_ID}`]: { status: 204, body: null },
    },
    PATH,
  );
  const row = await rowOf("acme.io");

  fireEvent.click(within(row).getByRole("button", { name: "Remove acme.io" }));

  await waitFor(() =>
    expect(
      within(screen.getByRole("list", { name: "Domains" })).queryByRole("listitem", { name: "acme.io" }),
    ).toBeNull(),
  );
  expect(await rowOf("acme.com")).toBeVisible();
  expect(writes(api.requests)).toEqual([`DELETE ${DOMAINS}/${VERIFIED_ID}`]);
});

// fails if: a removal the API refused takes the domain out of the list, or says nothing
it("a removal the API refuses keeps the domain and says why", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      [DOMAINS]: domains(ACME_IO),
      [`DELETE ${DOMAINS}/${VERIFIED_ID}`]: refused(
        403,
        "forbidden",
        "Only Owners can manage the workspace's security",
      ),
    },
    PATH,
  );
  const row = await rowOf("acme.io");

  fireEvent.click(within(row).getByRole("button", { name: "Remove acme.io" }));

  expect(await within(row).findByRole("alert")).toHaveTextContent("Only Owners can manage the workspace's security");
  expect(await rowOf("acme.io")).toBeVisible();
});

// fails if: the page stays blank or silent when the domains cannot be read, or does not read them again on retry
it("domains that cannot be read say so and are read again on retry", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      [DOMAINS]: [{ status: 503, body: {} }, domains(ACME_IO)],
    },
    PATH,
  );

  expect(await screen.findByRole("heading", { name: "Couldn’t load domains" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));

  expect(await rowOf("acme.io")).toBeVisible();
});

// fails if: a session that ended while reading or acting on Security leaves the page instead of signing out
it.each([
  ["reading", `GET ${DOMAINS}`],
  ["adding", `POST ${DOMAINS}`],
  ["verifying", `POST ${DOMAINS}/${PENDING_ID}/verify`],
  ["removing", `DELETE ${DOMAINS}/${PENDING_ID}`],
])("an ended session while %s signs out", async (action, request) => {
  renderApp(
    {
      "/api/me": [SIGNED_IN, UNAUTHENTICATED],
      "/api/rooms": NO_ROOMS,
      [DOMAINS]: action === "reading" ? UNAUTHENTICATED : domains(ACME_COM),
      [request]: UNAUTHENTICATED,
    },
    PATH,
  );
  if (action === "reading") {
    expect(await screen.findByRole("button", { name: "Sign in with Google" })).toBeVisible();
    return;
  }
  const row = await rowOf("acme.com");

  if (action === "adding") {
    fireEvent.change(screen.getByRole("textbox", { name: "Domain" }), { target: { value: "acme.io" } });
    fireEvent.click(screen.getByRole("button", { name: "Add domain" }));
  } else {
    fireEvent.click(
      within(row).getByRole("button", { name: `${action === "verifying" ? "Verify" : "Remove"} acme.com` }),
    );
  }

  expect(await screen.findByRole("button", { name: "Sign in with Google" })).toBeVisible();
});

// fails if: the form's submission is left to the browser, which would reload the page
it("adding keeps the page: the form's submission stays with the screen", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      [DOMAINS]: domains(),
      [`POST ${DOMAINS}`]: { status: 201, body: domain(NEW_ID, "acme.com", null) },
    },
    PATH,
  );
  await screen.findByText("No domains yet.");
  fireEvent.change(screen.getByRole("textbox", { name: "Domain" }), { target: { value: "acme.com" } });

  expect(fireEvent.submit(screen.getByRole("form", { name: "Add a domain" }))).toBe(false);
  expect(await rowOf("acme.com")).toBeVisible();
});

// fails if: leaving Security while the domains are read does not cancel the reading
it("leaving Security while it is read cancels the reading", async () => {
  const { api } = renderApp(
    { "/api/me": SIGNED_IN, "/api/rooms": NO_ROOMS, [DOMAINS]: Promise.withResolvers<never>().promise },
    PATH,
  );
  await waitFor(() => expect(api.requests).toContain(`GET ${DOMAINS}`));
  const signal = api.signals[api.requests.indexOf(`GET ${DOMAINS}`)];
  expect(signal?.aborted).toBe(false);

  cleanup();

  expect(signal?.aborted).toBe(true);
  await act(async () => undefined);
});
