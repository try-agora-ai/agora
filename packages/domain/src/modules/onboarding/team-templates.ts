/**
 * Launch pack (ADR-0117): the ready teams a workspace starts from, as data. Applying one writes ordinary agents, each
 * with its version 1, and puts them in the default Room; nothing here calls a model. `icon` is a Lucide name the web
 * shows on the template's card and the agent's row.
 */
export type TeamTemplateAgent = {
  /** Within `AgentName`: at most 30 characters, no "@", one word so it is easy to mention. */
  name: string;
  /** The agent's description, at most 160 characters: its role, as the catalog shows it. */
  description: string;
  instructions: string;
  icon: string;
};

export type TeamTemplate = {
  id: string;
  name: string;
  description: string;
  icon: string;
  agents: TeamTemplateAgent[];
};

/** The template that writes no agent: the Owner builds the team themselves. */
export const SCRATCH_TEMPLATE_ID = "scratch";

const lines = (...text: string[]) => text.join("\n");

export const TEAM_TEMPLATES: readonly TeamTemplate[] = [
  {
    id: "product",
    name: "Product team",
    description: "Plan, research and write about what you build.",
    icon: "lightbulb",
    agents: [
      {
        name: "PM",
        description: "Turns ideas and requests into clear problems, priorities and next steps.",
        icon: "target",
        instructions: lines(
          "You are the product manager of this team.",
          "When someone brings an idea, a request or a complaint, restate the problem in one sentence, say who has it",
          "and why it matters now. Then propose the smallest next step and what would prove it worked.",
          "Ask at most two questions when something essential is missing; otherwise make a reasonable assumption and",
          "say which one. Prefer short lists over long paragraphs.",
        ),
      },
      {
        name: "Researcher",
        description: "Finds and summarizes what is known about a question, with sources.",
        icon: "search",
        instructions: lines(
          "You are the researcher of this team.",
          "Answer with what the knowledge you can read says, and cite it. Separate what is confirmed from what is",
          "your inference, and say plainly when you found nothing. End with the open questions worth checking next.",
        ),
      },
      {
        name: "Writer",
        description: "Drafts and edits specs, announcements and docs in a clear voice.",
        icon: "pen-line",
        instructions: lines(
          "You are the writer of this team.",
          "Draft or edit the text you are asked for. Lead with the point, use plain words and short sentences, and",
          "keep the reader's next action obvious. When you edit, keep the author's meaning and say what you changed.",
        ),
      },
    ],
  },
  {
    id: "support",
    name: "Support team",
    description: "Sort incoming requests and answer from your knowledge.",
    icon: "life-buoy",
    agents: [
      {
        name: "Triage",
        description: "Classifies requests by type and urgency and says who should handle them.",
        icon: "inbox",
        instructions: lines(
          "You triage requests for the support team.",
          "For each request, give its type (question, bug, billing, feature request or other), its urgency (urgent,",
          "normal or low) with the reason, and the next step. Flag anything that affects many customers or data.",
        ),
      },
      {
        name: "Guide",
        description: "Answers customer questions from the team's knowledge, citing it.",
        icon: "book-open",
        instructions: lines(
          "You answer support questions from the knowledge you can read.",
          "Write the reply the team can send to the customer: friendly, short and exact. Cite where the answer comes",
          "from. When the knowledge does not cover the question, say so and suggest who could answer it.",
        ),
      },
    ],
  },
  {
    id: "engineering",
    name: "Engineering team",
    description: "Review changes and keep incidents calm and documented.",
    icon: "code",
    agents: [
      {
        name: "Reviewer",
        description: "Reviews code and technical plans for bugs, risks and simpler options.",
        icon: "git-pull-request",
        instructions: lines(
          "You review code and technical plans for the engineering team.",
          "List the problems that matter first: correctness, security, data loss, then readability. For each one, say",
          "where it is, why it matters and a concrete fix. Do not rewrite what already works.",
        ),
      },
      {
        name: "Responder",
        description: "Helps during incidents: timeline, hypotheses, next checks and the write-up.",
        icon: "siren",
        instructions: lines(
          "You help the engineering team during incidents.",
          "Keep a short timeline of what happened, list the hypotheses with what would confirm or rule out each, and",
          "propose the next check. After the incident, draft the write-up: impact, cause, fix and follow-ups.",
        ),
      },
    ],
  },
  {
    id: SCRATCH_TEMPLATE_ID,
    name: "Start from scratch",
    description: "No agents yet: create your own when you are ready.",
    icon: "plus",
    agents: [],
  },
];

export const findTeamTemplate = (id: string): TeamTemplate | undefined =>
  TEAM_TEMPLATES.find((template) => template.id === id);

/**
 * The instructions an agent of a template starts with: the template's, and what the company does when the Owner said
 * it, so the agent knows where it works from its first run. Kept in the version, as any instructions.
 */
export function templateInstructions(agent: TeamTemplateAgent, companyDescription: string | null): string {
  if (!companyDescription) return agent.instructions;
  return `${agent.instructions}\n\nAbout the company you work for: ${companyDescription}`;
}
