/** An agent the person can ask from Work's search: Metis, in the personal chat, or one of the workspace's. */
export type AskableAgent = { id: string; name: string; metis: boolean };

/**
 * What "Ask …" in Work's search offers. `Ask Atlas: summarize the launch` asks Atlas that text; `Ask At` lists the
 * agents whose name starts with "At", to pick one and go on typing. Anything else is a search, and offers nothing.
 */
export type AskOffer =
  | { kind: "none" }
  | { kind: "pick"; agents: AskableAgent[] }
  | { kind: "ask"; agent: AskableAgent; text: string };

const WITH_TEXT = /^ask\s+([^:]+?)\s*:\s*([\s\S]*)$/i;
const NAMING = /^ask(?:\s+([^:]*))?$/i;

export function askOffer(query: string, agents: AskableAgent[]): AskOffer {
  const typed = query.trimStart();
  const withText = WITH_TEXT.exec(typed);
  if (withText?.[1] !== undefined) {
    const name = withText[1].toLocaleLowerCase();
    const agent =
      agents.find((each) => each.name.toLocaleLowerCase() === name) ??
      agents.find((each) => each.name.toLocaleLowerCase().startsWith(name));
    return agent ? { kind: "ask", agent, text: (withText[2] ?? "").trim() } : { kind: "none" };
  }
  const naming = NAMING.exec(typed.trimEnd());
  if (!naming) return { kind: "none" };
  const prefix = (naming[1] ?? "").trim().toLocaleLowerCase();
  const found = agents.filter((each) => each.name.toLocaleLowerCase().startsWith(prefix));
  return found.length === 0 ? { kind: "none" } : { kind: "pick", agents: found };
}

/** What the search field reads once an agent was picked: its name, ready for the text. */
export const askPrefix = (agent: AskableAgent) => `Ask ${agent.name}: `;
