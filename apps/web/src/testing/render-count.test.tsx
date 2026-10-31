import { act, render } from "@testing-library/react";
import { memo, useState } from "react";
import { expect, it } from "vitest";
import { countRenders } from "./render-count.ts";

// #467: the count of renders the conversation's tests read, checked on components whose renders are known.

function Leaf({ label }: { label: string }) {
  return <span>{label}</span>;
}
const Kept = memo(function Kept({ label }: { label: string }) {
  return <span>{label}</span>;
});

let bump: () => void = () => undefined;
function Parent() {
  const [count, setCount] = useState(0);
  bump = () => setCount((value) => value + 1);
  return (
    <div>
      <Leaf label={`count ${count}`} />
      <Kept label="kept" />
    </div>
  );
}

// fails if: a mount is not counted, a component drawn again is not, or one that kept its render is
it("counts each component that rendered, by name, and the commits; one that kept its render is not counted", () => {
  const mounting = countRenders();
  render(<Parent />);
  const mounted = mounting.stop();

  const updating = countRenders();
  act(() => bump());
  const updated = updating.stop();

  expect(mounted.renders).toEqual({ Parent: 1, Leaf: 1, Kept: 1 });
  expect(mounted.commits).toBe(1);
  expect(updated.renders).toEqual({ Parent: 1, Leaf: 1 });
  expect(updated.commits).toBe(1);
});

// fails if: renders after stop are counted, or a second stop answers what the first one did
it("nothing is counted once stopped", () => {
  render(<Parent />);
  const counter = countRenders();
  counter.stop();

  act(() => bump());

  expect(counter.stop()).toEqual({ renders: {}, commits: 0 });
});
