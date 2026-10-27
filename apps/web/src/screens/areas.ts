import { lazyArea } from "@/lib/lazy-area.tsx";

// #457: the page to sign in, the invite and creating a workspace are in the first chunk. Work, with the Room, and each
// page of Manage are chunks of their own, downloaded when the person enters them; Library is one too (`Work.tsx`).
export const work = lazyArea("work", () => import("./Work.tsx").then((module) => module.Work));
export const members = lazyArea("members", () => import("./Members.tsx").then((module) => module.Members));
export const manageAllRooms = lazyArea("manageAllRooms", () =>
  import("./ManageAllRooms.tsx").then((module) => module.ManageAllRooms),
);
export const manageRuns = lazyArea("manageRuns", () => import("./ManageRuns.tsx").then((module) => module.ManageRuns));

/** Every area in, as the screen tests render them. */
export const preloadAreas = () =>
  Promise.all([work, members, manageAllRooms, manageRuns].map((area) => area.preload()));
