/**
 * ADR-0159 (#1350): whether the workspace's plan lets the Connectors send one more of its documents to the Core. The
 * plan and the storage snapshot are the API's (ADR-0004), so the Connectors ask it.
 */
export interface IndexingAllowance {
  allows(workspaceId: string): Promise<boolean>;
}
