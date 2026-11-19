import { screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { portraitImages } from "@/testing/portrait-images.ts";
import { NO_ROOMS, renderApp, SIGNED_IN, USER } from "@/testing/render-app.tsx";

// ADR-0137 (#1203): the person's own provider photo in their menu, and each person's in Manage → People.

const BRUNO = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const person = (userId: string, name: string, email: string, photoVersion: string | null) => ({
  userId,
  name,
  email,
  photoVersion,
  role: "owner" as const,
  canCreateAgents: true,
  allowedToCreateAgents: true,
});

// fails if: the person's menu keeps their initials though they have a photo, or asks for another person's
it("the person's menu shows their own photo", async () => {
  portraitImages();
  renderApp(
    {
      "/api/me": { status: 200, body: { ...SIGNED_IN.body, user: { ...USER, photoVersion: "3" } } },
      "/api/rooms": NO_ROOMS,
    },
    "/",
  );

  const profile = await within(await screen.findByRole("navigation", { name: "Sidebar" })).findByRole("button", {
    name: USER.name,
  });
  expect(await within(profile).findByRole("presentation")).toHaveAttribute("src", `/api/people/${USER.id}/photo?v=3`);
});

// fails if: People shows initials for a person with a photo, or a photo for one without
it("Manage → People shows each person's photo, and the initials without one", async () => {
  portraitImages();
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/members": {
        status: 200,
        body: {
          members: [person(USER.id, USER.name, USER.email, null), person(BRUNO, "Bruno Lima", "bruno@acme.com", "7")],
          invites: [],
        },
      },
    },
    "/manage/people",
  );

  const people = await screen.findByRole("list", { name: "People" });
  const bruno = within(people).getByRole("listitem", { name: "Bruno Lima" });
  expect(await within(bruno).findByRole("presentation")).toHaveAttribute("src", `/api/people/${BRUNO}/photo?v=7`);
  const self = within(people).getByRole("listitem", { name: `${USER.name} (you)` });
  expect(within(self).queryByRole("presentation")).toBeNull();
});
