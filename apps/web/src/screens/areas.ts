import { lazyArea } from "@/lib/lazy-area.tsx";

// #457: the page to sign in, the invite and creating a workspace are in the first chunk. Work, with the Room, is a
// chunk of its own, downloaded when the person enters it; Library and Manage are too, inside Work's shell (#474).
export const work = lazyArea("work", () => import("./Work.tsx").then((module) => module.Work));
