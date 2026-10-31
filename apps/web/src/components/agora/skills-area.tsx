import type { MeResponse } from "@agora/contracts";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import type { ApiClient, ApiFailure } from "@/lib/api.ts";
import { AGENTS_PATH, type Route, SKILLS_PATH, skillPath } from "@/lib/route.ts";
import { ConnectionNotFound } from "./connection-page.tsx";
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
  if (route.kind !== "skills" && route.kind !== "skill") return null;
  if (role !== "owner") {
    return (
      <ConnectionNotFound
        action={
          <Button variant="outline" onClick={() => go(AGENTS_PATH)}>
            Go to Agents
          </Button>
        }
      />
    );
  }
  if (route.kind === "skills") return <SkillsLibrary {...common} onOpen={(id) => go(skillPath(id))} />;
  // The `key` remounts the page when the address names another Skill, so nothing read for it stays.
  return <SkillPage key={route.skillId} {...common} skillId={route.skillId} onBack={() => go(SKILLS_PATH)} />;
}
