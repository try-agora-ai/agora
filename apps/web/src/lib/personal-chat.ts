/**
 * #900, #901: the personal chat stays out of Work until the last delivery of #801 gives it its conversation. With it on,
 * Work opens on the chat's home and keeps no last Room.
 */
export const personalChatOn = () => import.meta.env.VITE_PERSONAL_CHAT === "true";
