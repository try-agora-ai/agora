import { defineSignal } from "@temporalio/workflow";

/**
 * #255: an Owner reconnected the Connection of the sync, whose credential works again. A sync that waits for it goes
 * on at once; without it, the sync looks at the connector again after its wait.
 */
export const reconnectedSignal = defineSignal("reconnected");
