import {
  ForgetMemoryBody,
  fromPublicId,
  MarkMemoryBody,
  MemoryChangeBody,
  type MemoryHistoryResponse,
  type MemoryItem,
  MemoryParam,
  type RoomMemoryResponse,
  RoomMemorySettingsBody,
  RoomParam,
  toPublicId,
} from "@agora/contracts";
import {
  contestMemory,
  type Deps,
  eraseMemory,
  forgetMemory,
  listRoomMemory,
  markMemory,
  readMemoryHistory,
  setRoomMemory,
  setWorkspaceRoomMemory,
} from "@agora/domain";
import { Hono } from "hono";
import { z } from "zod";
import type { WorkspaceEnv } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";
import { memoryProblem } from "./room-memory.problems.ts";
import { toRoomEventDto } from "./rooms.dto.ts";
import { NOT_FOUND } from "./rooms.problems.ts";

type ItemView = Extract<Awaited<ReturnType<typeof listRoomMemory>>, { ok: true }>["value"]["items"][number];

const bare = (kind: "room" | "memory" | "user", id: string) => z.string().parse(fromPublicId(kind, id));
const iso = (at: Date | null) => (at === null ? null : at.toISOString());
const userOf = (id: string | null) => (id === null ? null : toPublicId("user", id));

/** One version of an item, as the API shows it: a literal object, so a new column is never shown by accident. */
const toMemoryItemDto = (item: ItemView): MemoryItem => ({
  memoryId: toPublicId("memory", item.id),
  kind: item.kind,
  status: item.status,
  statement: item.statement,
  rationale: item.rationale,
  sourceSeqs: item.sourceSeqs,
  assigneeUserId: userOf(item.assigneeUserId),
  dueAt: iso(item.dueAt),
  validFrom: item.validFrom.toISOString(),
  validTo: iso(item.validTo),
  recordedAt: item.recordedAt.toISOString(),
  supersededAt: iso(item.supersededAt),
  supersedesId: item.supersedesId === null ? null : toPublicId("memory", item.supersedesId),
  confirmedBy: userOf(item.confirmedBy),
  admission:
    item.admission === null
      ? null
      : {
          ...item.admission,
          evidence: item.admission.evidence.map((source) => ({
            ...source,
            author: { type: source.author.type, id: toPublicId(source.author.type, source.author.id) },
          })),
        },
  contestedBy: userOf(item.contestedBy),
  contestedAt: iso(item.contestedAt),
  reprocessRequestedAt: iso(item.reprocessRequestedAt),
  conflictWithId: item.conflictWithId === null ? null : toPublicId("memory", item.conflictWithId),
  retractedBy: userOf(item.retractedBy),
  retractedAt: iso(item.retractedAt),
  retractedReason: item.retractedReason,
  retractedNote: item.retractedNote,
  erased: item.erased,
  canErase: item.canErase,
});

/** #988 (ADR-0110): the Room's memory: the panel, "Mark as decision", History, Forget, Delete permanently, the switch. */
export const roomMemoryRoutes = (deps: Deps) =>
  new Hono<WorkspaceEnv>()
    .get("/memory", validate("param", RoomParam), async (c) => {
      const result = await listRoomMemory({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        roomId: bare("room", c.req.valid("param").roomId),
      });
      if (!result.ok) return problem(c, NOT_FOUND);
      const body: RoomMemoryResponse = {
        ...result.value,
        items: result.value.items.map(toMemoryItemDto),
        forgotten: result.value.forgotten.map(toMemoryItemDto),
      };
      return c.json(body);
    })
    .post("/memory", validate("param", RoomParam), validate("json", MarkMemoryBody), async (c) => {
      const { assigneeUserId, dueAt, supersedesId, ...body } = c.req.valid("json");
      const result = await markMemory({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        ...body,
        roomId: bare("room", c.req.valid("param").roomId),
        assigneeUserId: assigneeUserId === undefined ? undefined : bare("user", assigneeUserId),
        dueAt: dueAt === undefined ? undefined : new Date(dueAt),
        supersedesId: supersedesId === undefined ? undefined : bare("memory", supersedesId),
      });
      if (!result.ok) return problem(c, memoryProblem(result.error));
      return c.json(toRoomEventDto(result.value.event), result.value.resent ? 200 : 201);
    })
    .put("/memory/settings", validate("param", RoomParam), validate("json", RoomMemorySettingsBody), async (c) => {
      const result = await setRoomMemory({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        roomId: bare("room", c.req.valid("param").roomId),
        enabled: c.req.valid("json").enabled,
      });
      if (!result.ok) return problem(c, memoryProblem(result.error));
      return c.json(result.value);
    })
    .put(
      "/memory/workspace-settings",
      validate("param", RoomParam),
      validate("json", RoomMemorySettingsBody),
      async (c) => {
        const result = await setWorkspaceRoomMemory({ ...deps, logger: c.get("logger") }, c.get("auth"), {
          roomId: bare("room", c.req.valid("param").roomId),
          enabled: c.req.valid("json").enabled,
        });
        if (!result.ok) return problem(c, memoryProblem(result.error));
        return c.json(result.value);
      },
    )
    .get("/memory/:memoryId/history", validate("param", MemoryParam), async (c) => {
      const { roomId, memoryId } = c.req.valid("param");
      const result = await readMemoryHistory({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        roomId: bare("room", roomId),
        memoryId: bare("memory", memoryId),
      });
      if (!result.ok) return problem(c, NOT_FOUND);
      const body: MemoryHistoryResponse = { items: result.value.map(toMemoryItemDto) };
      return c.json(body);
    })
    .post(
      "/memory/:memoryId/contest",
      validate("param", MemoryParam),
      validate("json", MemoryChangeBody),
      async (c) => {
        const { roomId, memoryId } = c.req.valid("param");
        const result = await contestMemory({ ...deps, logger: c.get("logger") }, c.get("auth"), {
          roomId: bare("room", roomId),
          memoryId: bare("memory", memoryId),
          eventId: c.req.valid("json").eventId,
        });
        if (!result.ok) return problem(c, memoryProblem(result.error));
        return c.json(toRoomEventDto(result.value.event), result.value.resent ? 200 : 201);
      },
    )
    .post("/memory/:memoryId/forget", validate("param", MemoryParam), validate("json", ForgetMemoryBody), async (c) => {
      const { roomId, memoryId } = c.req.valid("param");
      const result = await forgetMemory({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        roomId: bare("room", roomId),
        memoryId: bare("memory", memoryId),
        ...c.req.valid("json"),
      });
      if (!result.ok) return problem(c, memoryProblem(result.error));
      return c.json(toRoomEventDto(result.value.event), result.value.resent ? 200 : 201);
    })
    .post("/memory/:memoryId/erase", validate("param", MemoryParam), validate("json", MemoryChangeBody), async (c) => {
      const { roomId, memoryId } = c.req.valid("param");
      const result = await eraseMemory({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        roomId: bare("room", roomId),
        memoryId: bare("memory", memoryId),
        eventId: c.req.valid("json").eventId,
      });
      if (!result.ok) return problem(c, memoryProblem(result.error));
      return c.json(toRoomEventDto(result.value.event), result.value.resent ? 200 : 201);
    });
