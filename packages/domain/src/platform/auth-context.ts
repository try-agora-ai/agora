/** The role of a person in the workspace (glossary: Owner and member). */
export type WorkspaceRole = "owner" | "member";

/**
 * Who is acting and in which workspace. Every function that touches workspace data receives it explicitly
 * (ADR-0009); it only exists after the session's workspace was checked against `workspace_member`.
 */
export type AuthContext = {
  userId: string;
  workspaceId: string;
  role: WorkspaceRole;
};
