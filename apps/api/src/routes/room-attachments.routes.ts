import {
  type AttachmentResponse,
  RoomAttachmentParam,
  RoomParam,
  toPublicId,
  UploadAttachmentForm,
} from "@agora/contracts";
import {
  ATTACHMENT_MAX_BYTES,
  ATTACHMENT_MAX_NAME_LENGTH,
  type Deps,
  openAttachment,
  uploadAttachmentWithinPlan,
} from "@agora/domain";
import { recordAttachmentUpload } from "@agora/telemetry";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { STORAGE_LIMIT_REACHED } from "../http/file-upload.ts";
import type { WorkspaceEnv } from "../http/middlewares/session.ts";
import { type ProblemInput, problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";
import { NOT_FOUND, ROOM_ARCHIVED } from "./rooms.problems.ts";

// Room for the parts and the headers of the form around the file itself.
const FORM_OVERHEAD_BYTES = 64 * 1024;

type UploadErrorCode = Extract<Awaited<ReturnType<typeof uploadAttachmentWithinPlan>>, { ok: false }>["error"]["code"];

const TOO_LARGE = {
  status: 413,
  code: "payload_too_large",
  title: "The file is too large",
  detail: `file: Send a file of at most ${ATTACHMENT_MAX_BYTES / (1024 * 1024)} MB.`,
} as const;

/** What each refusal of an upload answers; the type keeps it whole. */
const UPLOAD_PROBLEMS: Record<UploadErrorCode, ProblemInput<ContentfulStatusCode>> = {
  room_not_found: NOT_FOUND,
  not_a_member: { status: 403, code: "forbidden", title: "Forbidden", detail: "Join the Room to write in it." },
  room_archived: ROOM_ARCHIVED,
  file_too_large: TOO_LARGE,
  // #709 review: the Connectors keep a name of at most 255 characters.
  file_name_too_long: {
    status: 400,
    code: "validation_failed",
    title: "Invalid request",
    detail: `file: Use a file name of at most ${ATTACHMENT_MAX_NAME_LENGTH} characters.`,
  },
  file_type_not_supported: {
    status: 415,
    code: "file_type_not_supported",
    title: "File type not supported",
    detail: "file: Send an image, a PDF, a text, Markdown or CSV file, or a Word, PowerPoint or Excel document.",
  },
  storage_limit_reached: STORAGE_LIMIT_REACHED,
};

/**
 * #709: the files sent with the Rooms' messages. Sent before the message that names them; opened by a redirect to an
 * address the Connectors give for a few minutes. Mounted only by `roomRoutes` under `/:roomId`, behind its session and
 * workspace check.
 */
export const roomAttachmentRoutes = (deps: Deps) =>
  new Hono<WorkspaceEnv>()
    .post(
      "/attachments",
      validate("param", RoomParam),
      // A body past the limit is refused before it is read whole; the use case checks the file itself.
      bodyLimit({
        maxSize: ATTACHMENT_MAX_BYTES + FORM_OVERHEAD_BYTES,
        onError: (c) => {
          recordAttachmentUpload("file_too_large");
          return problem(c, TOO_LARGE);
        },
      }),
      validate("form", UploadAttachmentForm),
      async (c) => {
        const { file } = c.req.valid("form");
        const result = await uploadAttachmentWithinPlan({ ...deps, logger: c.get("logger") }, c.get("auth"), {
          // The schema checked the prefix: what follows it is the bare id (ADR-0013).
          roomId: c.req.valid("param").roomId.slice("room_".length),
          name: file.name,
          content: new Uint8Array(await file.arrayBuffer()),
        });
        // The count of what is sent, by outcome only: never the name (ADR-0014).
        recordAttachmentUpload(result.ok ? "accepted" : result.error.code);
        if (!result.ok) return problem(c, UPLOAD_PROBLEMS[result.error.code]);
        const { id, name, kind, sizeBytes } = result.value;
        const body: AttachmentResponse = { id: toPublicId("file", id), name, kind, sizeBytes };
        return c.json(body, 201);
      },
    )
    .get("/attachments/:fileId", validate("param", RoomAttachmentParam), async (c) => {
      const param = c.req.valid("param");
      const result = await openAttachment({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        // The schema checked the prefixes: what follows each is the bare id (ADR-0013).
        roomId: param.roomId.slice("room_".length),
        fileId: param.fileId.slice("file_".length),
      });
      // Who may not read the Room learns no more than of a file that does not exist.
      if (!result.ok) return problem(c, NOT_FOUND);
      // The address is signed for minutes and names the file: no cache keeps it past them.
      c.header("cache-control", "no-store");
      return c.redirect(result.value, 302);
    });
