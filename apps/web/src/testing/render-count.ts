// #467: how many times a component rendered, read from React's own commits through the hook React DevTools uses. It is
// installed by the first setup file, before react-dom loads, which is when React looks for it.

type Fiber = {
  type: unknown;
  flags: number;
  child: Fiber | null;
  sibling: Fiber | null;
  alternate: Fiber | null;
};

// React's flag on a fiber whose component ran in the commit (`PerformedWork`).
const PERFORMED_WORK = 1;

// #819: on the global, not in this module. React stays loaded across test files and reports to the first hook it found,
// while `vi.resetModules()` or the next setup run load this module again: every copy has to read the same counts.
declare global {
  var __agoraRenderCounts: { counting: Map<string, number> | null; commits: number } | undefined;
}
const counts = () => {
  globalThis.__agoraRenderCounts ??= { counting: null, commits: 0 };
  return globalThis.__agoraRenderCounts;
};

const nameOf = (fiber: Fiber) => (typeof fiber.type === "function" ? fiber.type.name : undefined);

function add(fiber: Fiber) {
  const name = nameOf(fiber);
  const { counting } = counts();
  if (name && counting) counting.set(name, (counting.get(name) ?? 0) + 1);
}

/** Every fiber of a subtree mounted in the commit: each one rendered. */
function mounted(fiber: Fiber | null) {
  for (let each = fiber; each; each = each.sibling) {
    add(each);
    mounted(each.child);
  }
}

/** The fibers of the committed tree that rendered: a subtree whose children did not change was not reached. */
function visit(fiber: Fiber) {
  const before = fiber.alternate;
  if (!before) {
    add(fiber);
    mounted(fiber.child);
    return;
  }
  if (fiber.flags & PERFORMED_WORK) add(fiber);
  if (fiber.child === before.child) return;
  for (let child = fiber.child; child; child = child.sibling) visit(child);
}

Object.assign(globalThis, {
  __REACT_DEVTOOLS_GLOBAL_HOOK__: {
    supportsFiber: true,
    renderers: new Map(),
    // The id React gives itself back on each commit, unused here.
    inject: Object,
    checkDCE: () => undefined,
    onCommitFiberRoot: (_renderer: number, root: { current: Fiber }) => {
      if (!counts().counting) return;
      counts().commits += 1;
      for (let child = root.current.child; child; child = child.sibling) visit(child);
    },
    onCommitFiberUnmount: () => undefined,
    onPostCommitFiberRoot: () => undefined,
  },
});

/**
 * Counts, from now, the renders of each component by its function's name, and React's commits. `stop` ends it and
 * answers what was counted.
 */
export function countRenders() {
  const state = counts();
  state.counting = new Map();
  state.commits = 0;
  return {
    stop: () => {
      const counted = { renders: Object.fromEntries(state.counting ?? []), commits: state.commits };
      state.counting = null;
      return counted;
    },
  };
}
