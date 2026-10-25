import type { Root } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";

/**
 * ADR-0067: reference definitions (`[1]: https://…`) are not read, so they show as the text the model wrote, and
 * `[text][label]` stays text; the models write links inline.
 */
const NO_DEFINITIONS = { disable: { null: ["definition"] } };

/**
 * #314: an agent's reply read as Markdown, GitHub's flavor, as the models write it. #457: this module is a chunk of its
 * own, imported only by `message-markdown.tsx`, so the page to sign in never downloads the parser.
 */
export const parseMarkdown = (markdown: string): Root =>
  fromMarkdown(markdown, { extensions: [gfm(), NO_DEFINITIONS], mdastExtensions: [gfmFromMarkdown()] });
