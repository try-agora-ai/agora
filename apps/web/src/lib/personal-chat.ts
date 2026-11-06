/**
 * #903: the functional conversation stays behind staged activation until #921 opens it to everyone. With it on,
 * Work opens on the chat's home and keeps no last Room.
 */
export const personalChatOn = () => import.meta.env.VITE_PERSONAL_CHAT === "true";
