import { z } from "zod";
import { CollectionId, MemoryId, UserId } from "./ids.ts";

/** Closed list of API error codes. The web decides by `code`, never by the text. */
export const ProblemCode = z.enum([
  "validation_failed",
  "propagation_would_widen_access",
  "propagation_route_conflict",
  "not_found",
  // ADR-0124: the server has no VAPID keys, so it sends no browser notification.
  "push_unavailable",
  "internal_error",
  "unauthorized",
  "payload_too_large",
  "bad_request",
  // Signed in, but the session has no workspace yet: the web shows "Create workspace".
  "workspace_required",
  "already_in_workspace",
  // #1074 (ADR-0127): sign-up is by invitation, and the person's address has no sign-up invite, or an expired or
  // revoked one.
  "signup_invite_required",
  "signup_invite_expired",
  "signup_invite_revoked",
  // #1413 (ADR-0173): a member invited the address, so the person joins that workspace; or the address already took
  // its Trial.
  "workspace_invite_pending",
  "trial_already_used",
  // Only Owners manage the people of the workspace (#10), and only admins of a Room manage its members (#14).
  "forbidden",
  // The change would leave the workspace without an Owner.
  "last_owner",
  // #14: the change would leave the Room without an admin; another member must be promoted first.
  "last_admin",
  // The person is already in the workspace (an invite) or in the Room (adding them), or the agent in the Room (#17).
  "already_a_member",
  "role_unchanged",
  // #115: the Room already has the name it would be renamed to.
  "room_name_unchanged",
  "invite_not_pending",
  // The invite link cannot be used, and why: the web shows a message for each.
  "invite_email_mismatch",
  "invite_accepted",
  "invite_revoked",
  "invite_expired",
  // The session's address was not confirmed by the provider; the email link confirms it.
  "email_unverified",
  // #1080: the account has no name and the acceptance gave none; the web asks it before joining.
  "name_required",
  // #16: another active agent of the workspace has this name, in any combination of capitals.
  "agent_name_taken",
  // #16: the model is not among those the model providers list.
  "model_not_supported",
  // #950: the default of a new agent is a model the workspace switched off.
  "default_model_not_allowed",
  // #16: an archived agent is restored before it is edited; #17: or before it is added to a Room.
  "agent_archived",
  // #17: a mention of an agent not in the Room or archived, or of a person not in it; `mention` says which.
  "mention_not_available",
  // ADR-0135: a direct message is between two people; the personal chat is the place to talk alone.
  "cannot_message_yourself",
  // #383: a message that mentions more agents than one message may call (3 by default) is refused whole.
  "too_many_agents",
  // #709 (d): the draft could not be rewritten now: no model of the workspace, or it did not answer in time.
  "draft_rewrite_unavailable",
  // #761: Metis could not answer now: no model of the workspace, or it failed or did not answer in time.
  "agent_assist_unavailable",
  // #1338: the workspace is out of credits with the billing switch on: an assist of an editor is refused.
  "out_of_credits",
  // ADR-0159 (#1350): with the billing switch on, a file that would take the workspace past its plan's limit of files
  // kept is refused.
  "storage_limit_reached",
  // #1043: a Room has one call at a time; and calls need a meeting bot configured.
  "call_in_progress",
  "calls_unavailable",
  // #1232: the email with a person's feedback did not leave; the web keeps the text so they can send it again.
  "feedback_not_sent",
  // #709 (d): too many rewrites asked by the person in a minute; `retryAfterSeconds` says when to ask again.
  "rate_limited",
  // #383: an agent the message mentions already has the most requests waiting in the Room (5 by default); `mention`
  // says which agent, and the message is refused whole.
  "agent_queue_full",
  // #162: the eventId was already used in the Room by another person or for another operation; the event is not sent.
  "event_id_conflict",
  // #20: the run did not stop at a limit nor fail, so it has no line in the Room to dismiss.
  "run_not_dismissable",
  // #233: the run did not fail nor stop at a limit, its line was dismissed, or its agent left the Room: there is
  // nothing to try again.
  "run_not_retryable",
  // #245: another active Collection of the workspace has this name, in any combination of capitals.
  "collection_name_taken",
  // #946: the workspace's Company stays open, keeps its name and is never removed.
  "company_collection_fixed",
  // #245: an item of the Collection names a data source the workspace does not have, or a node the Core does not.
  "data_source_not_found",
  "node_not_found",
  // #246: a file the Library does not take yet: not MD or TXT by its name, or not UTF-8 text.
  "file_type_not_supported",
  // #709: an attachment named by a message that was not sent to its Room.
  "attachment_not_found",
  // #251: the source of a Connection (Notion) did not answer, or refused its credential; trying again later may work.
  "source_unavailable",
  // #652: a service of the Library (the Core, the Connectors or the vault) is down; trying again later may work.
  "library_unavailable",
  // #255: the vault, which holds the providers' clients, could not be asked to start an OAuth flow; trying again may work.
  "provider_unavailable",
  // #1166: the workspace's subscription is connected already; disconnect it before connecting another account.
  "subscription_already_connected",
  // #1166: no device code of the subscription is waiting to be polled; connect to start one.
  "subscription_not_connecting",
  // #248: the Collection is linked to at least one Room and cannot be removed; `roomCount` says to how many.
  "collection_in_use",
  // #316: the Connection or the file feeds a Collection linked to a Room and is not removed; `roomCount` and
  // `collectionCount` say how many Rooms and Collections would lose content.
  "source_in_use",
  // #301: linking the Collection would leave active members of the Room unable to read it; `userIds` says who.
  "members_without_access",
  // #303: the person does not read every Collection the Room requires to enter it; `collections` says which.
  "missing_access",
  // #303: an access request for a person who already reads every Collection the Room requires.
  "nothing_to_request",
  // #382: the Tool's address is not `https` on a public address, and nothing was opened (ADR-0063).
  "tool_server_refused",
  // #382: the Tool's MCP server did not answer in time, or not as MCP; trying again may work.
  "tool_server_unavailable",
  // #382: the Tool's MCP server refused the token; nothing was kept.
  "tool_token_refused",
  // #382: an operation named is not among those the Tool's server offers.
  "tool_operation_not_found",
  // #642: the Tool's server registers no OAuth client and the catalog has none for it: connect it by an API key.
  "tool_oauth_unavailable",
  // #642: a Tool connected by OAuth is reconnected by OAuth, and one connected by an API key takes a new key.
  "tool_auth_method_mismatch",
  // #386: the approval was decided already, by someone else or by this person, and cannot be decided again.
  "approval_not_pending",
  // #386: the approval waited past its time (24 h by default) and expired, which counted as declined.
  "approval_expired",
  // #848: the proposal was already declined, or created; it takes no other decision.
  "proposal_decided",
  // #1405: the request for a Tool was accepted or declined already; it takes no other decision.
  "tool_request_decided",
  // #1405: the Tool asked for is no longer one the agent can be given (retired, for a Collection), or the agent is
  // archived: nothing was given.
  "tool_request_unavailable",
  // #387: the run already ended, so there is nothing to stop nor to remove from the queue.
  "run_not_stoppable",
  // #365: the message was written in an opening of the Room read before the author's suspension in it; it is not sent.
  "suspended_since_opened",
  // #439: the Room is archived, read-only: every write of it is refused until an admin restores it.
  "room_archived",
  // #439: restoring a Room that is not archived.
  "room_not_archived",
  // #439 (decision 4 of epic #437): the workspace's default Room, the General, is never archived.
  "default_room_not_archivable",
  // #644: another active Skill of the workspace has the name, in any capitals.
  "skill_name_taken",
  // #644: the Skill is archived; restore it before editing.
  "skill_archived",
  // ADR-0104: restricting the Collection would take it from someone the confirmation did not list; read the impact again.
  "audience_impact_changed",
  // #951: the group is not one of the workspace's active groups.
  "group_not_found",
  // #951: another active group of the workspace has the name, in any capitals.
  "group_name_taken",
  // #997: the workspace already has this domain in Security.
  "domain_already_added",
  // #997: another workspace verified this domain; which one is not said.
  "domain_unavailable",
  // #997: a domain of personal email (gmail.com, outlook.com…) belongs to no company and is not taken.
  "personal_domain",
  // #997: the DNS answered, without the domain's TXT record; adding it and verifying again may work.
  "domain_not_verified",
  // #997: the DNS did not answer; trying again later may work.
  "dns_unavailable",
  // #988 (ADR-0110): the Room's memory already has this statement, active (the database's unique index decides).
  "duplicate",
  // #988: an active item reads alike; `similar` says which, to replace it or keep both.
  "possible_duplicate",
  // #988: the Room already has 150 active items; forget or replace one first.
  "memory_full",
  // #988: the statement looks like a document number, a card, a key or a password, which memory never keeps.
  "sensitive",
  // #988 (D6): an admin turned the Room's memory off; its items stay, read-only.
  "memory_off",
  // Launch pack: a thumbs down was saved, but its "Redo" message was refused as a message would be.
  "ask_again_refused",
  // ADR-0123: the Routine is paused; its webhook fires nothing until someone resumes it.
  "routine_paused",
  // ADR-0123: the agent is not available in the Room (not in it, archived), or the Room takes no Routine (personal, archived).
  "routine_target_unavailable",
  // ADR-0152: the workspace has no subscription at the payment provider to manage or change; a checkout starts one.
  "subscription_required",
  // ADR-0152: a payment provider's event of a cycle the workspace has not opened yet; the provider tells it again.
  "payment_event_too_early",
  // ADR-0161: the workspace's plan sells no extra credit (the Trial, Enterprise, the internal plan): no top-up.
  "top_up_unavailable",
]);
export type ProblemCode = z.infer<typeof ProblemCode>;

/** API error body, in the RFC 9457 format (`application/problem+json`). */
export const Problem = z.strictObject({
  type: z.string(),
  title: z.string(),
  status: z.number().int(),
  code: ProblemCode,
  detail: z.string().optional(),
  requestId: z.string().optional(),
  // An extension member (RFC 9457) of `mention_not_available` and `agent_queue_full`: the mention refused, so the web
  // names it.
  mention: z.strictObject({ type: z.enum(["agent", "user"]), id: z.string() }).optional(),
  // The configured cap in an `agent_queue_full` refusal, independent of loaded history (#392).
  queueLimit: z.number().int().positive().optional(),
  // An extension member of `collection_in_use` (#248): how many Rooms the Collection is linked to; and of
  // `source_in_use` (#316): how many Rooms use a Collection the Connection or the file feeds.
  roomCount: z.number().int().positive().optional(),
  // An extension member of `collection_in_use` (#754, ADR-0082): how many agents know the Collection now.
  agentCount: z.number().int().positive().optional(),
  // An extension member of `members_without_access` when an agent brings them (#754): how many of the Collections
  // its members lack are not named, because the person adding the agent does not read them.
  hiddenCollectionCount: z.number().int().positive().optional(),
  // An extension member of `source_in_use` (#316): how many of those Collections are linked to a Room.
  collectionCount: z.number().int().positive().optional(),
  // An extension member of `members_without_access` (#301): the active members of the Room who lack access.
  userIds: z.array(UserId).min(1).optional(),
  // An extension member of `missing_access` (#303): the Collections of the Room's entry requirement the person lacks;
  // #754: and of `members_without_access` when an agent brings them: the ones its members do not all read.
  collections: z
    .array(z.strictObject({ collectionId: CollectionId, name: z.string() }))
    .min(1)
    .optional(),
  // An extension member of `possible_duplicate` (#988): the active items of the Room that read alike, up to 3.
  similar: z
    .array(z.strictObject({ memoryId: MemoryId, statement: z.string() }))
    .min(1)
    .optional(),
});
export type Problem = z.infer<typeof Problem>;
