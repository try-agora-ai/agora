/**
 * #1043 (F8): an agent's address for calendar invites: its name made plain and the last 12 hex digits of its id, at the
 * domain whose email routing delivers to the API, `atlas-0123456789ab@agents.tryagora.ai`. The digits find the agent;
 * the name only makes the address readable and must match.
 */
export const slugOf = (name: string) =>
  name
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 30) || "agent";

export const inviteAddressOf = (agent: { id: string; name: string }, domain: string) =>
  `${slugOf(agent.name)}-${agent.id.replace(/-/g, "").slice(-12)}@${domain}`;

/** The slug and the id's digits of an invite address of `domain`; null for any other address. */
export function readInviteAddress(address: string, domain: string): { slug: string; suffix: string } | null {
  const match = /^([a-z0-9-]+)-([0-9a-f]{12})@(.+)$/.exec(address.trim().toLowerCase());
  if (!match || match[3] !== domain.toLowerCase()) return null;
  return { slug: match[1] ?? "", suffix: match[2] ?? "" };
}
