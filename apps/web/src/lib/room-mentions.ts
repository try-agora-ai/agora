import type { ListedRoom } from "./api.ts";

export function withRoomMention(listed: ListedRoom[] | null, id: string, mentioned: boolean) {
  if (!listed?.some((room) => room.id === id && Boolean(room.mentioned) !== mentioned)) return listed;
  return listed.map((other) => (other.id === id ? { ...other, mentioned } : other));
}
