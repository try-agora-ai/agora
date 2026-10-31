import type { AgentResponse, AgentSkillChoiceListResponse } from "@agora/contracts";
import { Blocks, Check } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { SKILLS_PATH } from "@/lib/route.ts";
import { cn } from "@/lib/utils.ts";

type Props = {
  /** The active Skills of the workspace (`GET /agents/skills`); left out while read, `"failed"` if not read. */
  skills: AgentSkillChoiceListResponse["skills"] | "failed" | undefined;
  /** The Skills the agent has now: an archived one shows only here, to be removed, never to be picked anew (#644). */
  current: AgentResponse["skills"];
  selected: string[];
  onToggle: (skillId: string) => void;
  disabled: boolean;
  /** Why the API refused the Skills, under the list. */
  error: string | null;
  /** The empty section links to Library → Skills only for who may open it (an Owner). */
  canOpenSkills: boolean;
  /** Opens another address of Work. */
  go: (path: string) => void;
};

type Option = { id: string; name: string; meta: string };

/**
 * #645: the Skills section of the agent's editor, a piece of its own so the dialog and the page of #431 both use it,
 * after Dust's capabilities (journeys, J1) and the prototype's `capability-picker.tsx`. Picking a Skill gives the agent
 * its instructions in every run; its Collections and Tools still apply only where a Room allows them.
 */
export function SkillPicker({ skills, current, selected, onToggle, disabled, error, canOpenSkills, go }: Props) {
  const options: Option[] = Array.isArray(skills)
    ? [
        ...skills.map((skill) => ({ id: skill.id, name: skill.name, meta: skill.description })),
        // An archived Skill the agent has stays listed, checked, so it can be taken away; it is not offered otherwise.
        ...current
          .filter((skill) => skill.archived)
          .map((skill) => ({ id: skill.id, name: skill.name, meta: "Archived · keeps working for this agent" })),
      ]
    : [];
  return (
    <fieldset aria-labelledby="agent-skills-label" className="flex flex-col gap-3">
      <legend className="flex w-full items-baseline justify-between gap-2">
        <span id="agent-skills-label" className="text-sm leading-normal font-semibold">
          Skills
        </span>
        {options.length > 0 && (
          <span className="text-xs leading-normal text-muted-foreground">{`${selected.length} selected`}</span>
        )}
      </legend>
      <p className="text-xs leading-normal text-muted-foreground">
        Reusable instructions the agent follows when they apply. A skill's Collections and Tools work only in Rooms that
        allow them.
      </p>
      {skills === undefined && <Skeleton className="h-14" />}
      {skills === "failed" && (
        <p role="alert" className="text-xs leading-normal text-destructive">
          Couldn't read the skills of the workspace. Open the editor again; the agent keeps the ones it has.
        </p>
      )}
      {Array.isArray(skills) && options.length === 0 && (
        <div className="flex flex-col items-center gap-3 rounded-lg border border-border px-4 py-5 text-center">
          <Blocks aria-hidden className="size-5 text-muted-foreground" />
          <p className="text-13 leading-5 text-muted-foreground">
            No skills yet.{" "}
            {canOpenSkills ? (
              <>
                Create one in{" "}
                <a
                  href={SKILLS_PATH}
                  className="font-medium text-foreground underline underline-offset-4"
                  onClick={(event) => {
                    event.preventDefault();
                    go(SKILLS_PATH);
                  }}
                >
                  Library → Skills
                </a>
                , then pick it here.
              </>
            ) : (
              "An Owner creates them in Library → Skills, then you pick them here."
            )}
          </p>
        </div>
      )}
      {options.length > 0 && (
        <ul aria-label="Skills of the workspace" className="flex flex-col rounded-lg border border-border p-1">
          {options.map((option) => {
            const checked = selected.includes(option.id);
            return (
              <li key={option.id}>
                <label className="flex min-h-14 cursor-pointer items-center gap-3 rounded-md px-3 py-2 hover:bg-muted/50 has-disabled:cursor-default">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => onToggle(option.id)}
                    disabled={disabled}
                    className="peer sr-only"
                  />
                  <span
                    aria-hidden
                    className={cn(
                      "flex size-4 shrink-0 items-center justify-center rounded-sm peer-focus-visible:ring-3 peer-focus-visible:ring-ring/50",
                      checked ? "bg-primary text-primary-foreground" : "border border-input bg-background",
                    )}
                  >
                    {checked && <Check className="size-3" />}
                  </span>
                  <Blocks aria-hidden className="size-4.5 shrink-0 text-muted-foreground" />
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="truncate text-sm leading-normal font-medium">{option.name}</span>
                    {option.meta !== "" && (
                      <span className="truncate text-xs leading-normal text-muted-foreground">{option.meta}</span>
                    )}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
      {error !== null && (
        <p role="alert" className="text-xs leading-normal text-destructive">
          {error}
        </p>
      )}
    </fieldset>
  );
}
