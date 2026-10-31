import { expect, it } from "vitest";
import { followLocation } from "./location.ts";

// fails if: a follower hears the browser move after it stopped following, or does not hear where it moved to (#474)
it("a follower hears where the browser moved to until it stops following", () => {
  const heard: string[] = [];
  const stop = followLocation((pathname) => heard.push(pathname));

  window.history.pushState(null, "", "/manage/runs");
  window.dispatchEvent(new PopStateEvent("popstate"));
  stop();
  window.history.pushState(null, "", "/library/agents");
  window.dispatchEvent(new PopStateEvent("popstate"));

  expect(heard).toEqual(["/manage/runs"]);
});
