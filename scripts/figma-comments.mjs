import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

function readSection(path, fileKey) {
  const section = JSON.parse(readFileSync(path, "utf8"));
  if (
    section.fileKey !== fileKey ||
    !section.sectionId ||
    !Array.isArray(section.nodeIds) ||
    !section.nodeIds.includes(section.sectionId)
  ) {
    throw new Error("Invalid section manifest.");
  }
  return section;
}

function inSection(comment, section) {
  const pin = comment.client_meta;
  if (pin?.node_id) return section.nodeIds.includes(pin.node_id);
  const bounds = section.bounds;
  return Boolean(
    bounds &&
      pin &&
      pin.x >= bounds.x &&
      pin.x <= bounds.x + bounds.width &&
      pin.y >= bounds.y &&
      pin.y <= bounds.y + bounds.height,
  );
}

/** Runs against Figma's HTTP boundary; output and credentials are explicit for tests. */
export async function run(args, { env = process.env, fetch = globalThis.fetch, output = console.log } = {}) {
  try {
    const [command, fileKey, sectionFile, commentId, messageFile] = args;
    if (
      !((command === "list" && args.length === 3) || (command === "reply" && args.length === 5)) ||
      !/^[a-zA-Z0-9]+$/.test(fileKey ?? "")
    ) {
      output(
        "Usage: node scripts/figma-comments.mjs list <file-key> <section.json> | reply <file-key> <section.json> <root-comment-id> <message.txt>",
      );
      return 1;
    }
    const section = readSection(sectionFile, fileKey);
    const token = readFileSync(env.FIGMA_TOKEN_FILE ?? join(homedir(), ".config/agora/figma-token"), "utf8").trim();
    if (!token) throw new Error("Empty token.");
    const request = async (method, body) => {
      const response = await fetch(`https://api.figma.com/v1/files/${fileKey}/comments`, {
        method,
        headers: { "X-Figma-Token": token, "Content-Type": "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}),
        redirect: "error",
        signal: AbortSignal.timeout(20_000),
      });
      if (!response.ok) {
        output(`Figma request failed (HTTP ${response.status}).`);
        return null;
      }
      return response.json();
    };
    const result = await request("GET");
    if (!result) return 1;
    const { comments } = result;
    const threads = comments.filter(
      (comment) => !comment.parent_id && !comment.resolved_at && inSection(comment, section),
    );
    if (command === "reply") {
      if (!threads.some((comment) => comment.id === commentId)) {
        output("The comment is not an open root in this section. No reply was posted.");
        return 1;
      }
      const message = readFileSync(messageFile, "utf8").trim();
      if (!message || message.includes(token)) throw new Error("Invalid reply.");
      const reply = await request("POST", { comment_id: commentId, message });
      if (!reply) return 1;
      output(JSON.stringify(reply, null, 2).replaceAll(token, "[REDACTED]"));
      return 0;
    }
    output(
      JSON.stringify(
        threads.map((comment) => ({ ...comment, replies: comments.filter((reply) => reply.parent_id === comment.id) })),
        null,
        2,
      ).replaceAll(token, "[REDACTED]"),
    );
    return 0;
  } catch {
    // Third-party errors may reflect request headers; never print their body, cause or stack.
    output("Figma comments failed. Check the section manifest, token file, network and comment scopes.");
    return 1;
  }
}

if (import.meta.main) process.exitCode = await run(process.argv.slice(2));
