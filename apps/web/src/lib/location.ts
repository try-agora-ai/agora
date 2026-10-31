/** Follows the browser's back and forward, with the address it moved to. */
type Follower = (pathname: string) => void;

const followers = new Set<Follower>();

// #474: the one listener of the browser's back and forward.
window.addEventListener("popstate", () => {
  for (const each of followers) each(window.location.pathname);
});

/**
 * #474: `App` follows the browser for the pages outside Work (the invite, the address Work opens at) and Work for its
 * own; both read the same address. Returns how to stop following.
 */
export function followLocation(follower: Follower): () => void {
  followers.add(follower);
  return () => followers.delete(follower);
}
