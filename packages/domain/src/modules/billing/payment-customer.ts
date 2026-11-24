import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { PaymentProvider } from "../../ports/payment-provider.ts";
import { findBillingCustomer, insertBillingCustomer } from "./billing.repo.ts";

// ADR-0150: the payment provider and its customer of each workspace, shared by the plans' checkout and the top-ups'
// (ADR-0161).

export const PAYMENT_PROVIDER = "stripe" as const;
/** Who changed the plan and granted the credits, in the plan's history and the ledger. */
export const PROVIDER_ACTOR = `provider:${PAYMENT_PROVIDER}`;

/**
 * The workspace's customer, created at the provider when it has none. The provider's call is outside any transaction;
 * two first checkouts at once send the same idempotency key, get the same customer, and the link is written once.
 */
export async function workspaceCustomer(
  deps: Pick<Deps, "db" | "clock">,
  payments: PaymentProvider,
  auth: AuthContext,
): Promise<string> {
  const known = await findBillingCustomer(deps.db, auth, PAYMENT_PROVIDER);
  if (known !== null) return known;
  const workspaceRef = toPublicId("workspace", auth.workspaceId);
  const created = await payments.createCustomer({ workspaceRef, idempotencyKey: `customer:${workspaceRef}` });
  await insertBillingCustomer(
    deps.db,
    auth,
    { provider: PAYMENT_PROVIDER, customerId: created.customerId },
    deps.clock.now(),
  );
  // Read back: a workspace linked meanwhile keeps the customer it got first.
  return (await findBillingCustomer(deps.db, auth, PAYMENT_PROVIDER)) ?? created.customerId;
}
