import { expect, it } from "vitest";
import { isPersonalDomain } from "./personal-domains.ts";

// fails if: a common domain of personal email is taken as a company's (#997)
it.each([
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
])("%s is a personal email domain", (domain) => {
  expect(isPersonalDomain(domain)).toBe(true);
});

// fails if: a company's domain, or one that only ends like a personal one, is refused
it.each(["acme.com", "gmail.acme.com", "mygmail.com", "acme.com.br"])("%s is not a personal email domain", (domain) => {
  expect(isPersonalDomain(domain)).toBe(false);
});
