import type { MeResponse } from "@agora/contracts";
import type { ManagePage } from "./route.ts";

type WorkspaceRole = NonNullable<MeResponse["workspace"]>["role"];

/**
 * ADR-0107: whether the person reaches Manage → People, an Owner or a Manager. What the screen offers only; the API
 * decides by the `canX` functions of the policy module.
 */
export const managesPeople = (role: WorkspaceRole): boolean => role === "owner" || role === "manager";

/** ADR-0107: the pages of Manage a Manager has, People and Usage; the others read Rooms or rule the workspace. */
export const managerSees = (page: ManagePage): boolean => page.page === "members" || page.page === "usage";

/**
 * #996: whether the person reaches Library → Skills, as Governance's "Who can create Skills" lets them now. An Owner
 * always does, as the API answers for them too; the rest by what `/me` said. The API decides each change again.
 */
export const createsSkills = (workspace: Pick<NonNullable<MeResponse["workspace"]>, "role" | "canCreateSkills">) =>
  workspace.role === "owner" || workspace.canCreateSkills;
