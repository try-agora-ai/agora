import {
  DomainBody,
  type DomainListResponse,
  DomainParam,
  type DomainResponse,
  fromPublicId,
  toPublicId,
} from "@agora/contracts";
import { addDomain, type Deps, type DomainView, listDomains, removeDomain, verifyDomain } from "@agora/domain";
import type { Context } from "hono";
import { factory } from "../http/factory.ts";
import { requireSession, requireWorkspace } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";

const toDomainDto = (domain: DomainView): DomainResponse => ({
  id: toPublicId("domain", domain.id),
  domain: domain.domain,
  status: domain.status,
  txtRecord: domain.txtRecord,
  createdAt: domain.createdAt.toISOString(),
  verifiedAt: domain.verifiedAt?.toISOString() ?? null,
});

type SecurityError = {
  code:
    | "forbidden"
    | "domain_not_found"
    | "domain_already_added"
    | "domain_unavailable"
    | "personal_domain"
    | "domain_not_verified"
    | "dns_unavailable";
};

// A member or a Manager is in the workspace and knows it has Security: 403, not 404, as Governance (ADR-0107). A map,
// not a switch: the type requires every code, so there is no branch left for one the domain cannot answer.
const SECURITY_PROBLEMS: Record<SecurityError["code"], Parameters<typeof problem>[1]> = {
  forbidden: { status: 403, code: "forbidden", title: "Only Owners can manage the workspace's security" },
  domain_not_found: { status: 404, code: "not_found", title: "Not found" },
  domain_already_added: {
    status: 409,
    code: "domain_already_added",
    title: "The domain is already added",
    detail: "domain: This workspace already has this domain.",
  },
  // ADR-0109: the other workspace is never named.
  domain_unavailable: {
    status: 409,
    code: "domain_unavailable",
    title: "The domain is not available",
    detail: "domain: Another workspace has already verified this domain.",
  },
  personal_domain: {
    status: 422,
    code: "personal_domain",
    title: "The domain is of personal email",
    detail: "domain: Personal email domains, such as gmail.com, cannot be verified. Use your company's domain.",
  },
  domain_not_verified: {
    status: 422,
    code: "domain_not_verified",
    title: "The TXT record was not found",
    detail: "The domain's DNS has no TXT record with this value yet. DNS changes can take a while to propagate.",
  },
  dns_unavailable: {
    status: 503,
    code: "dns_unavailable",
    title: "The DNS did not answer",
    detail: "Try verifying again in a few minutes.",
  },
};

const securityProblem = (c: Context, error: SecurityError) => problem(c, SECURITY_PROBLEMS[error.code]);

// The schema already checked the prefix, so the conversion always answers; the fallback only satisfies the type.
const domainIdOf = (param: { domainId: string }) => fromPublicId("domain", param.domainId) ?? param.domainId;

/** #997: Manage → Security, the workspace's email domains, verified by a DNS TXT record (ADR-0109). */
export const securityRoutes = (deps: Deps) =>
  factory
    .createApp()
    .use(requireSession(deps), requireWorkspace)
    .get("/domains", async (c) => {
      const result = await listDomains(deps, c.get("auth"));
      if (!result.ok) return securityProblem(c, result.error);
      const body: DomainListResponse = { domains: result.value.map(toDomainDto) };
      return c.json(body, 200);
    })
    .post("/domains", validate("json", DomainBody), async (c) => {
      const result = await addDomain(deps, c.get("auth"), c.req.valid("json"));
      if (!result.ok) return securityProblem(c, result.error);
      return c.json(toDomainDto(result.value), 201);
    })
    .post("/domains/:domainId/verify", validate("param", DomainParam), async (c) => {
      const result = await verifyDomain(deps, c.get("auth"), { domainId: domainIdOf(c.req.valid("param")) });
      if (!result.ok) return securityProblem(c, result.error);
      return c.json(toDomainDto(result.value), 200);
    })
    .delete("/domains/:domainId", validate("param", DomainParam), async (c) => {
      const result = await removeDomain(deps, c.get("auth"), { domainId: domainIdOf(c.req.valid("param")) });
      if (!result.ok) return securityProblem(c, result.error);
      return c.body(null, 204);
    });
