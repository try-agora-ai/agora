/**
 * Controls that show on a message only while the pointer is over it or focus is inside, on devices with a fine
 * pointer: an always-visible row under every message crowds the conversation. Touch screens, with no hover, keep them
 * in view. Pair it with `data-reveal="hover"` so tests can tell which controls wait for the hover.
 */
export const HOVER_REVEAL =
  "transition-opacity motion-reduce:transition-none pointer-fine:opacity-0 pointer-fine:group-hover/message:opacity-100 pointer-fine:focus-visible:opacity-100 pointer-fine:focus-within:opacity-100 pointer-fine:data-[state=open]:opacity-100";
