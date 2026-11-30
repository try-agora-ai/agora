export { canAddAgentToRoom } from "./can-add-agent-to-room.ts";
export { canAppearInRoom } from "./can-appear-in-room.ts";
export { canArchiveRoom, canRestoreRoom } from "./can-archive-room.ts";
export {
  canAdmitRoomMemory,
  canConfirmMemory,
  canEraseMemory,
  canManageRoomMemory,
  canRecallMyRoomMemory,
  canRetractMemory,
  canSeeRoomMemory,
} from "./can-change-room-memory.ts";
export { canChangeRoomPermissions } from "./can-change-room-permissions.ts";
export { canChangeRoomWelcome } from "./can-change-room-welcome.ts";
export { canChangeTurnTaking } from "./can-change-turn-taking.ts";
export { canConnectOwnToolAccount } from "./can-connect-own-tool-account.ts";
export {
  canCreateWorkspace,
  type SignUpInviteState,
  type SignUpMode,
  type SignUpRefusal,
} from "./can-create-workspace.ts";
export { canDecideApproval } from "./can-decide-approval.ts";
export { canDecideToolRequest, canSeeToolRequest } from "./can-decide-tool-request.ts";
export { canDismissRun } from "./can-dismiss-run.ts";
export { canEditAgentKnowledge } from "./can-edit-agent-knowledge.ts";
export { agentsAreIdleInCall, spendVelocityReached } from "./can-fire-routine.ts";
export { canJoin, type JoinPerson } from "./can-join.ts";
export { canJoinInvitedWorkspace, type InvitedJoinRefusal } from "./can-join-invited-workspace.ts";
export { canJoinThemself } from "./can-join-themself.ts";
export { canMaintainCollection } from "./can-maintain-collection.ts";
export { canMakeApprovalRule, canRevokeApprovalRule } from "./can-make-approval-rule.ts";
export {
  type AgentCreation,
  type AgentManagerFacts,
  type CreationRule,
  canManageAgents,
} from "./can-manage-agents.ts";
export { canManageLibrary } from "./can-manage-library.ts";
export { canManageMembers, canRemoveMember } from "./can-manage-members.ts";
export { canManageModelSubscription } from "./can-manage-model-subscription.ts";
export { canManageModels } from "./can-manage-models.ts";
export { canManageGroups, canManagePeople, canRemoveFromWorkspace, canSeeUsage } from "./can-manage-people.ts";
export { canManageRoomAgents } from "./can-manage-room-agents.ts";
export { canCreateRoutine, canEditRoutine, canManageRoutine } from "./can-manage-routine.ts";
export { canManageSecurity } from "./can-manage-security.ts";
export { canCreateSkill, canManageSkills, type SkillCreatorFacts } from "./can-manage-skills.ts";
export { canManageTools } from "./can-manage-tools.ts";
export { canManageWorkspace } from "./can-manage-workspace.ts";
export { canPostMessage } from "./can-post-message.ts";
export { canDistributeMemory, canReadDerivedMemory } from "./can-propagate-memory.ts";
export { canRateReply, canSeeReplyRatings } from "./can-rate-reply.ts";
export { canReact } from "./can-react.ts";
export {
  canChangeConversation,
  canChangeRoom,
  canChangeRoomMembers,
  canReadConversation,
  canSeeRoom,
  type RoomKind,
} from "./can-read-conversation.ts";
export { canReadRoom, type RoomAccessFacts } from "./can-read-room.ts";
export { canRenameRoom } from "./can-rename-room.ts";
export { canRequestAccess } from "./can-request-access.ts";
export { canRetryRun } from "./can-retry-run.ts";
export { canRewriteDraft } from "./can-rewrite-draft.ts";
export { canAgentAnswer, canRunAnswerFor } from "./can-run-answer-for.ts";
export { canOfferToolOperation, canRunWithoutApproval, type ToolAccessLevel } from "./can-run-tool-operation.ts";
export {
  canSuggestToolInRoom,
  type UnavailableOperationReason,
  unavailableOperationReason,
} from "./can-search-tool-operations.ts";
export { canSeeAgent } from "./can-see-agent.ts";
export { canSeeAllRooms } from "./can-see-all-rooms.ts";
export { canManageAgentCaps, canManageBilling, canSeeBilling } from "./can-see-billing.ts";
export { canSeeCollection } from "./can-see-collection.ts";
export { canSeeEntryRequirement } from "./can-see-entry-requirement.ts";
export { canSeePersonPhoto } from "./can-see-person-photo.ts";
export { canSeeRuns } from "./can-see-runs.ts";
export { canSetUpWorkspace } from "./can-set-up-workspace.ts";
export { agentCapDecision, canStartWorking } from "./can-spend-on-run.ts";
export {
  canBeHeardInCall,
  canBeHeardInExternalCall,
  canBringAgentToMeeting,
  canEndCall,
  canJoinCall,
  canStartCall,
  canStayInCall,
} from "./can-start-call.ts";
export { canStartDirectMessage } from "./can-start-direct-message.ts";
export { canSteerRun } from "./can-steer-run.ts";
export { canStopRun } from "./can-stop-run.ts";
export { canTalkToAgent } from "./can-talk-to-agent.ts";
export { canUseFeature, type FeatureFacts, WORKSPACE_FEATURES, type WorkspaceFeature } from "./can-use-feature.ts";
export { canIndexKnowledge, canStoreFile, canUseModel, type PlanFacts } from "./can-use-plan.ts";
export { canUseToolInRoom, toolRefusalInRoom } from "./can-use-tool-in-room.ts";
export { type CollectionAccessFacts, missingCollections } from "./missing-collections.ts";
