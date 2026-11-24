import { proxyActivities } from "@temporalio/workflow";
import type { ChatTurnActivities } from "../activities/chat-turns.ts";
import { CHAT_TURN_ACTIVITY } from "./chat-turn-options.ts";

// #1328 (ADR-0117): the turn of a Room's agents after a person's message that @mentions none, started by the API once
// per message. The workflow is the activity itself: it has nothing of its own to decide.
const { takeChatTurn } = proxyActivities<ChatTurnActivities>(CHAT_TURN_ACTIVITY);

export const chatTurnWorkflow = takeChatTurn;
