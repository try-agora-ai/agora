import type { MeResponse } from "@agora/contracts";
import type { ManagePage } from "./route.ts";

type WorkspaceRole = NonNullable<MeResponse["workspace"]>["role"];

/**
 * ADR-0107: whether the person reaches Manage → People, an Owner or a Manager. What the screen offers only; the API
 * decides by the `canX` functions of the policy module.
 */
export const managesPeople = (role: WorkspaceRole): boolean => role === "owner" || role === "manager";

/**
 * ADR-0107: the pages of Manage a Manager has, People, Usage and (#1378) Billing, without its payment; the others read
 * Rooms or rule the workspace.
 */
export const managerSees = (page: ManagePage): boolean =>
  page.page === "members" || page.page === "usage" || page.page === "billing";

/**
 * #1378: whether the person reaches Manage → Billing, an Owner or a Manager. What the screen offers only; the API
 * decides by `canSeeBilling`.
 */
export const seesBilling = (role: WorkspaceRole): boolean => role === "owner" || role === "manager";

/**
 * #996: whether the person reaches Library → Skills, as Governance's "Who can create Skills" lets them now. An Owner
 * always does, as the API answers for them too; the rest by what `/me` said. The API decides each change again.
 */
export const createsSkills = (workspace: Pick<NonNullable<MeResponse["workspace"]>, "role" | "canCreateSkills">) =>
  workspace.role === "owner" || workspace.canCreateSkills;

/**
 * #1351 (ADR-0160): whether the band of the cycle's credits shows: at 100% in all of Work to whoever sees Usage, at 50
 * and 80% only in Manage and to an Owner. What the screen offers only; the API decides who reads the share.
 */
export const showsCreditBand = (threshold: 50 | 80 | 100 | null, role: WorkspaceRole, inManage: boolean): boolean =>
  threshold !== null && managesPeople(role) && (threshold === 100 || (inManage && role === "owner"));
