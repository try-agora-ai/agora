import {
  type AttachmentResponse,
  fromPublicId,
  RoomAttachmentParam,
  RoomParam,
  toPublicId,
  UploadAttachmentForm,
} from "@agora/contracts";
import { ATTACHMENT_MAX_BYTES, type Deps, openAttachment, uploadAttachment } from "@agora/domain";
import { recordAttachmentUpload } from "@agora/telemetry";
import type { Context } from "hono";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { WorkspaceEnv } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";
import { assertNever, NOT_FOUND, ROOM_ARCHIVED } from "./rooms.problems.ts";

// Room for the parts and the headers of the form around the file itself.
const FORM_OVERHEAD_BYTES = 64 * 1024;

const tooLarge = (c: Context) =>
  problem(c, {
    status: 413,
    code: "payload_too_large",
    title: "The file is too large",
    detail: `file: Send a file of at most ${ATTACHMENT_MAX_BYTES / (1024 * 1024)} MB.`,
  });

/**
 * #709: the files sent with the Rooms' messages. Sent before the message that names them; opened by a redirect to an
 * address the Connectors give for a few minutes. Mounted only by `roomRoutes`, behind its session and workspace check.
 */
export const roomAttachmentRoutes = (deps: Deps) =>
  new Hono<WorkspaceEnv>()
    .post(
      "/:roomId/attachments",
      validate("param", RoomParam),
      // A body past the limit is refused before it is read whole; the use case checks the file itself.
      bodyLimit({
        maxSize: ATTACHMENT_MAX_BYTES + FORM_OVERHEAD_BYTES,
        onError: (c) => {
          recordAttachmentUpload("file_too_large");
          return tooLarge(c);
        },
      }),
      validate("form", UploadAttachmentForm),
      async (c) => {
        const { file } = c.req.valid("form");
        const result = await uploadAttachment({ ...deps, logger: c.get("logger") }, c.get("auth"), {
          // The schema already checked the prefix; the conversion cannot fail here.
          roomId: fromPublicId("room", c.req.valid("param").roomId) ?? "",
          name: file.name,
          content: new Uint8Array(await file.arrayBuffer()),
        });
        // The count of what is sent, by outcome only: never the name (ADR-0014).
        recordAttachmentUpload(result.ok ? "accepted" : result.error.code);
        if (!result.ok) {
          switch (result.error.code) {
            case "room_not_found":
              return problem(c, NOT_FOUND);
            case "not_a_member":
              return problem(c, {
                status: 403,
                code: "forbidden",
                title: "Forbidden",
                detail: "Join the Room to write in it.",
              });
            case "room_archived":
              return problem(c, ROOM_ARCHIVED);
            case "file_too_large":
              return tooLarge(c);
            case "file_type_not_supported":
              return problem(c, {
                status: 415,
                code: "file_type_not_supported",
                title: "File type not supported",
                detail:
                  "file: Send an image, a PDF, a text, Markdown or CSV file, or a Word, PowerPoint or Excel document.",
              });
            default:
              return assertNever(result.error);
          }
        }
        const { id, name, kind, sizeBytes } = result.value;
        const body: AttachmentResponse = { id: toPublicId("file", id), name, kind, sizeBytes };
        return c.json(body, 201);
      },
    )
    .get("/:roomId/attachments/:fileId", validate("param", RoomAttachmentParam), async (c) => {
      const param = c.req.valid("param");
      const result = await openAttachment({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        // The schema already checked the prefixes; the conversions cannot fail here.
        roomId: fromPublicId("room", param.roomId) ?? "",
        fileId: fromPublicId("file", param.fileId) ?? "",
      });
      if (!result.ok) {
        switch (result.error.code) {
          // Who may not read the Room learns no more than of a file that does not exist.
          case "room_not_found":
          case "attachment_not_found":
            return problem(c, NOT_FOUND);
          default:
            return assertNever(result.error);
        }
      }
      // The address is signed for minutes and names the file: no cache keeps it past them.
      c.header("cache-control", "no-store");
      return c.redirect(result.value, 302);
    });
