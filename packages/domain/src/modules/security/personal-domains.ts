/**
 * #997: domains of personal email, which belong to no company: anyone gets an address there, so verifying one would
 * let auto-join (slice 9 of epic #947) take in strangers. The common ones worldwide and in Brazil; a company can still
 * be refused one it really owns only if it is listed here.
 */
const PERSONAL_DOMAINS = new Set([
  "aol.com",
  "bol.com.br",
  "gmail.com",
  "gmx.com",
  "gmx.net",
  "googlemail.com",
  "hotmail.com",
  "hotmail.com.br",
  "icloud.com",
  "ig.com.br",
  "live.com",
  "mac.com",
  "mail.com",
  "me.com",
  "msn.com",
  "outlook.com",
  "outlook.com.br",
  "pm.me",
  "proton.me",
  "protonmail.com",
  "terra.com.br",
  "uol.com.br",
  "yahoo.com",
  "yahoo.com.br",
  "yandex.com",
  "zoho.com",
]);

/** Whether `domain`, lowercase as the contract reads it, is one of personal email. */
export const isPersonalDomain = (domain: string): boolean => PERSONAL_DOMAINS.has(domain);
