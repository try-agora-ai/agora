import type { GovernanceResponse } from "@agora/contracts";
import { Check, ShieldCheck, Users, UsersRound } from "lucide-react";
import { useState } from "react";
import { cn } from "@/lib/utils.ts";

type Option = GovernanceResponse["agentCreation"];
type Rule = Option["rule"];

/** What an Owner saves for one option: the groups named only with `groups`. */
export type CreationChoice = { rule: Rule; groupIds: string[] };

type Props = {
  /** "agent-creation" or "skill-creation": the radios' name and the prefix of the ids. */
  name: string;
  label: string;
  option: Option;
  /** What each rule means for this option. */
  descriptions: Record<Rule, string>;
  /** The active groups of the workspace, by name. */
  groups: Array<{ id: string; name: string }>;
  saving: boolean;
  onChange: (choice: CreationChoice) => void;
};

// The box only draws a group's checkbox, whose state the tests read by its role.
// Stryker disable next-line StringLiteral: drawing only, see above.
const BOX = "flex size-4 shrink-0 items-center justify-center rounded-sm";
// Stryker disable next-line StringLiteral: drawing only, see above.
const BOX_CHECKED = "bg-primary text-primary-foreground";
// Stryker disable next-line StringLiteral: drawing only, see above.
const BOX_UNCHECKED = "border border-input bg-background";

const RULES: Array<{ value: Rule; label: string; icon: typeof Users }> = [
  { value: "everyone", label: "Everyone", icon: Users },
  { value: "owners", label: "Owners only", icon: ShieldCheck },
  { value: "groups", label: "Groups", icon: UsersRound },
];

/**
 * #948, #996: one Governance option, "Who can create agents" or "Who can create Skills" (Dust's Admin → Governance as
 * reference): Everyone, Owners only, or Groups with the groups chosen. Choosing Groups opens the list of groups; it is
 * saved with the first group checked, as Groups without a group is not a rule, and the last group stays checked.
 */
export function CreationOptionField({ name, label, option, descriptions, groups, saving, onChange }: Props) {
  const [pickingGroups, setPickingGroups] = useState(false);
  const rule = pickingGroups ? "groups" : option.rule;
  // The API names groups only under `groups`.
  const chosen = new Set(option.groups.map((group) => group.id));

  function chooseRule(next: Rule) {
    if (next === "groups") {
      setPickingGroups(true);
      return;
    }
    setPickingGroups(false);
    onChange({ rule: next, groupIds: [] });
  }

  function toggle(groupId: string) {
    const groupIds = chosen.has(groupId) ? [...chosen].filter((id) => id !== groupId) : [...chosen, groupId];
    // The page then shows what the API answered: Groups when it saved, the rule the workspace has when it failed.
    setPickingGroups(false);
    onChange({ rule: "groups", groupIds });
  }

  return (
    <div className="flex flex-col gap-2">
      <div role="radiogroup" aria-labelledby={`${name}-label`} className="flex flex-col gap-2">
        <p id={`${name}-label`} className="text-sm leading-5.5 font-medium">
          {label}
        </p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {RULES.map((choice) => (
            <label
              key={choice.value}
              className="flex cursor-pointer flex-col gap-1.5 rounded-lg border border-border p-4 has-checked:border-primary has-checked:ring-1 has-checked:ring-primary has-disabled:cursor-default has-focus-visible:ring-2 has-focus-visible:ring-ring"
            >
              <span className="flex items-center gap-2 text-sm leading-normal font-medium text-primary">
                <input
                  type="radio"
                  name={name}
                  value={choice.value}
                  checked={rule === choice.value}
                  onChange={() => chooseRule(choice.value)}
                  disabled={saving}
                  aria-describedby={`${name}-${choice.value}`}
                  className="sr-only"
                />
                <choice.icon aria-hidden className="size-4" />
                {choice.label}
              </span>
              <span id={`${name}-${choice.value}`} className="text-xs leading-normal text-muted-foreground">
                {descriptions[choice.value]}
              </span>
            </label>
          ))}
        </div>
      </div>
      {rule === "groups" && (
        <fieldset className="flex flex-col gap-1 rounded-lg border border-border p-2">
          <legend className="px-1 text-xs leading-normal text-muted-foreground">Groups that can create</legend>
          {groups.length === 0 ? (
            <p className="px-2 py-1.5 text-sm leading-normal text-muted-foreground">
              No groups yet. Create one in Manage → People.
            </p>
          ) : (
            groups.map((group) => {
              const checked = chosen.has(group.id);
              // Stryker disable next-line ConditionalExpression: the mark only draws the checkbox, whose state the tests read by its role.
              // Stryker disable next-line LogicalOperator: the mark only draws the checkbox, whose state the tests read by its role.
              const checkMark = checked && <Check className="size-3" />;
              // Stryker disable next-line ConditionalExpression: the box only draws the checkbox, whose state the tests read by its role.
              const box = checked ? BOX_CHECKED : BOX_UNCHECKED;
              return (
                <label
                  key={group.id}
                  className="flex min-h-10 cursor-pointer items-center gap-3 rounded-md px-2 hover:bg-muted has-disabled:cursor-default has-focus-visible:ring-3 has-focus-visible:ring-ring/50"
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    // Groups needs one group at least: the last one checked stays until another rule is chosen.
                    disabled={saving || (checked && chosen.size === 1)}
                    onChange={() => toggle(group.id)}
                    className="peer sr-only"
                  />
                  <span aria-hidden className={cn(BOX, box)}>
                    {checkMark}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-sm leading-normal">{group.name}</span>
                </label>
              );
            })
          )}
        </fieldset>
      )}
    </div>
  );
}
