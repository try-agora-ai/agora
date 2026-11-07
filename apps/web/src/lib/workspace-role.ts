import type { MeResponse } from "@agora/contracts";

type WorkspaceRole = NonNullable<MeResponse["workspace"]>["role"];

/**
 * ADR-0107: whether the person reaches Manage → People, an Owner or a Manager. What the screen offers only; the API
 * decides by the `canX` functions of the policy module.
 */
export const managesPeople = (role: WorkspaceRole): boolean => role === "owner" || role === "manager";
