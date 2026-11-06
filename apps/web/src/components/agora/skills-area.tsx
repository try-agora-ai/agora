import type { MeResponse } from "@agora/contracts";
import type { ReactNode } from "react";
import type { ApiClient, ApiFailure } from "@/lib/api.ts";
import { personalChatOn } from "@/lib/personal-chat.ts";
import {
  AGENTS_PATH,
  editSkillPath,
  NEW_SKILL_CONVERSATION_PATH,
  NEW_SKILL_FROM_SCRATCH_PATH,
  NEW_SKILL_PATH,
  type Route,
  SKILLS_PATH,
  skillPath,
} from "@/lib/route.ts";
import { LibraryNotFound } from "./library-not-found.tsx";
import { SkillPage } from "./skill-page.tsx";
import { SkillsLibrary } from "./skills-library.tsx";

type Props = {
  route: Route;
  role: NonNullable<MeResponse["workspace"]>["role"];
  client: ApiClient;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  /** Opens another address of Work. */
  go: (path: string) => void;
  /** The connection band, under the header (#121). */
  banner?: ReactNode;
};

/**
 * The page of Library → Skills the address names (#645): the list or one Skill; `null` outside Skills. Only an Owner
 * manages them (#644): to anyone else every address of Skills reads "Page not found", as a Skill that does not exist,
 * and the API is not asked, as Library → Tools does.
 */
export function skillsPageOf({ route, role, go, ...common }: Props): ReactNode {
  if (
    route.kind !== "skills" &&
    route.kind !== "new-skill" &&
    route.kind !== "new-skill-from-scratch" &&
    route.kind !== "skill" &&
    route.kind !== "edit-skill"
  ) {
    return null;
  }
  if (role !== "owner") {
    return <LibraryNotFound destination="Agents" onBack={() => go(AGENTS_PATH)} />;
  }
  // #777: the editor opens over the list or the Skill's page, which stays under it, so closing it gives the focus back
  // to what opened it.
  if (route.kind === "skills" || route.kind === "new-skill" || route.kind === "new-skill-from-scratch") {
    return (
      <SkillsLibrary
        {...common}
        onOpen={(id) => go(skillPath(id))}
        creating={route.kind !== "skills"}
        withMetis={route.kind === "new-skill"}
        onCreate={(withMetis) => go(withMetis ? NEW_SKILL_PATH : NEW_SKILL_FROM_SCRATCH_PATH)}
        onFromConversation={personalChatOn() ? () => go(NEW_SKILL_CONVERSATION_PATH) : undefined}
        onCloseEditor={() => go(SKILLS_PATH)}
      />
    );
  }
  const { skillId } = route;
  // The `key` remounts the page when the address names another Skill, so nothing read for it stays.
  return (
    <SkillPage
      key={skillId}
      {...common}
      skillId={skillId}
      onBack={() => go(SKILLS_PATH)}
      editing={route.kind === "edit-skill"}
      onEdit={() => go(editSkillPath(skillId))}
      onCloseEditor={() => go(skillPath(skillId))}
    />
  );
}
