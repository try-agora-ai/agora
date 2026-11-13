/** A name as the captions and the people list may spell it differently: no accents, no case, single spaces. */
export const normalizeName = (name: string) =>
  name
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();

/**
 * #1043: the person of the Room a speaker of the call is, by name: the same full name, or else the same first name
 * when only one member has it. Never a guess between two; a guest of the meeting matches nobody.
 */
export function matchSpeaker(speaker: string, members: Array<{ userId: string; name: string }>): string | undefined {
  const wanted = normalizeName(speaker);
  const full = members.filter((member) => normalizeName(member.name) === wanted);
  if (full.length === 1) return full[0]?.userId;
  if (full.length > 1) return undefined;
  const first = wanted.split(" ")[0];
  const byFirst = members.filter((member) => normalizeName(member.name).split(" ")[0] === first);
  return byFirst.length === 1 ? byFirst[0]?.userId : undefined;
}
