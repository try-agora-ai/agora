/** The role of a person in the workspace (glossary: Owner, Manager and member; ADR-0107). */
export type WorkspaceRole = "owner" | "manager" | "member";

/**
 * Who is acting and in which workspace. Every function that touches workspace data receives it explicitly
 * (ADR-0009); it only exists after the session's workspace was checked against `workspace_member`.
 */
export type AuthContext = {
  userId: string;
  workspaceId: string;
  role: WorkspaceRole;
};

/** A system operation carries its workspace without impersonating a person (ADR-0116). */
export type WorkspaceScope = Pick<AuthContext, "workspaceId">;
