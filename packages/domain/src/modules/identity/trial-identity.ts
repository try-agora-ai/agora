/** Gmail ignores the dots of the local part, and googlemail.com is the same mailbox as gmail.com. */
const GMAIL = new Set(["gmail.com", "googlemail.com"]);

/**
 * #1413 (ADR-0173): the mailbox an address reaches, which takes one Trial: lowercase, without a `+tag` (the provider
 * delivers `ada+2@` to `ada@`), and without the dots Gmail ignores. Only the Trial counts by it; sign-in and invites
 * keep the address as the person typed it.
 */
export function trialIdentityOf(email: string): string {
  const address = email.trim().toLowerCase();
  const at = address.lastIndexOf("@");
  if (at <= 0) return address;
  let local = address.slice(0, at);
  let domain = address.slice(at + 1);
  const plus = local.indexOf("+");
  // A local part that is only a tag stays as it is: nothing would be left of it.
  if (plus > 0) local = local.slice(0, plus);
  if (GMAIL.has(domain)) {
    local = local.replaceAll(".", "");
    domain = "gmail.com";
  }
  return `${local}@${domain}`;
}
