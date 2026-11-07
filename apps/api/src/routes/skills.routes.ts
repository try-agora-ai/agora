import {
  fromPublicId,
  SkillAssistBody,
  type SkillAssistResponse,
  SkillBody,
  type SkillListResponse,
  SkillParam,
  type SkillResponse,
  toPublicId,
} from "@agora/contracts";
import {
  archiveSkill,
  assistSkill,
  createSkill,
  type Deps,
  editSkill,
  getSkill,
  listSkills,
  restoreSkill,
  type SkillView,
} from "@agora/domain";
import type { Context } from "hono";
import { factory } from "../http/factory.ts";
import { requireSession, requireWorkspace } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";
import { metisBodyLimit, metisProblem } from "./metis.problems.ts";

const assertNever = (value: never): never => {
  throw new Error(`Unhandled error code: ${JSON.stringify(value)}`);
};

type SkillError =
  | { code: "forbidden" }
  | { code: "skill_not_found" }
  | { code: "skill_archived" }
  | { code: "skill_name_taken" }
  | { code: "tool_not_found" };

export const toSkillDto = (skill: SkillView): SkillResponse => ({
  id: toPublicId("skill", skill.id),
  name: skill.name,
  description: skill.description,
  whenToUse: skill.whenToUse,
  instructions: skill.instructions,
  version: skill.version,
  archived: skill.archived,
  editedAt: skill.editedAt.toISOString(),
  tools: skill.tools.map((each) => ({ id: toPublicId("tool", each.id), name: each.name })),
  usedBy: skill.usedBy.map((each) => ({ id: toPublicId("agent", each.id), name: each.name, archived: each.archived })),
  origin: skill.origin,
});

/** The bare id of the Skill of the route; the schema already checked its prefix. */
const skillIdOf = (param: { skillId: string }) => fromPublicId("skill", param.skillId) ?? "";

/** The body as the domain takes it: the Tools by their bare ids (ADR-0013), checked by the schema already. */
export const fieldsOf = (body: SkillBody) => ({
  ...body,
  toolIds: body.toolIds.map((id) => fromPublicId("tool", id) ?? ""),
});

// The `detail` of the field errors starts with the field, as the 400 of the contract does: the form shows it there.
export function skillProblem(c: Context, error: SkillError) {
  switch (error.code) {
    // Only an Owner manages the Skills, and anyone else is answered as for a Skill that does not exist (#644).
    case "forbidden":
    case "skill_not_found":
      return problem(c, { status: 404, code: "not_found", title: "Not found" });
    case "skill_archived":
      return problem(c, {
        status: 409,
        code: "skill_archived",
        title: "The skill is archived",
        detail: "Restore it before editing.",
      });
    case "skill_name_taken":
      return problem(c, {
        status: 409,
        code: "skill_name_taken",
        title: "The name is taken",
        detail: "name: Another skill in this workspace has this name.",
      });
    // A Tool of another workspace is answered as one removed, without telling which.
    case "tool_not_found":
      return problem(c, {
        status: 422,
        code: "validation_failed",
        title: "A Tool is not available",
        detail: "toolIds: Choose Tools of this workspace that are not retired.",
      });
    default:
      return assertNever(error);
  }
}

/** The Skills an Owner writes in Library → Skills (#644): create, list, read, edit, archive and restore. */
export const skillRoutes = (deps: Deps) =>
  factory
    .createApp()
    .use(requireSession(deps), requireWorkspace)
    .post("/", validate("json", SkillBody), async (c) => {
      const result = await createSkill(
        { ...deps, logger: c.get("logger") },
        c.get("auth"),
        fieldsOf(c.req.valid("json")),
      );
      if (!result.ok) return skillProblem(c, result.error);
      return c.json(toSkillDto(result.value), 201);
    })
    // #764, ADR-0083: Metis in the Skill's editor; who may not manage Skills is answered as for nothing there.
    .post("/assist", metisBodyLimit, validate("json", SkillAssistBody), async (c) => {
      const { draft, messages } = c.req.valid("json");
      const result = await assistSkill({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        // The schema checked each id's prefix: what follows it is the bare id (ADR-0013).
        draft: { ...draft, toolIds: draft.toolIds.map((id) => id.slice("tool_".length)) },
        messages,
      });
      if (!result.ok) return metisProblem(c, result.error);
      const answer: SkillAssistResponse = {
        text: result.value.text,
        suggestions: result.value.suggestions.map((suggestion) =>
          suggestion.field === "toolIds"
            ? { field: suggestion.field, value: suggestion.value.map((id) => toPublicId("tool", id)) }
            : suggestion,
        ),
      };
      return c.json(answer, 200);
    })
    .get("/", async (c) => {
      const result = await listSkills(deps, c.get("auth"));
      if (!result.ok) return skillProblem(c, result.error);
      const body: SkillListResponse = { skills: result.value.map(toSkillDto) };
      return c.json(body, 200);
    })
    .get("/:skillId", validate("param", SkillParam), async (c) => {
      const result = await getSkill(deps, c.get("auth"), skillIdOf(c.req.valid("param")));
      if (!result.ok) return skillProblem(c, result.error);
      return c.json(toSkillDto(result.value), 200);
    })
    .put("/:skillId", validate("param", SkillParam), validate("json", SkillBody), async (c) => {
      const result = await editSkill(
        { ...deps, logger: c.get("logger") },
        c.get("auth"),
        skillIdOf(c.req.valid("param")),
        fieldsOf(c.req.valid("json")),
      );
      if (!result.ok) return skillProblem(c, result.error);
      return c.json(toSkillDto(result.value), 200);
    })
    .post("/:skillId/archive", validate("param", SkillParam), async (c) => {
      const result = await archiveSkill(
        { ...deps, logger: c.get("logger") },
        c.get("auth"),
        skillIdOf(c.req.valid("param")),
      );
      if (!result.ok) return skillProblem(c, result.error);
      return c.json(toSkillDto(result.value), 200);
    })
    .post("/:skillId/restore", validate("param", SkillParam), async (c) => {
      const result = await restoreSkill(
        { ...deps, logger: c.get("logger") },
        c.get("auth"),
        skillIdOf(c.req.valid("param")),
      );
      if (!result.ok) return skillProblem(c, result.error);
      return c.json(toSkillDto(result.value), 200);
    });
