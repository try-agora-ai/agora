import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { AttachmentCard } from "./attachment-card.tsx";

const attachment = (kind: "png" | "jpg" | "gif" | "webp" | "pdf") => ({
  id: "file_1",
  name: `Board.${kind}`,
  kind,
  sizeBytes: 2048,
  href: "/file_1",
});

// fails if: an image kind shows as a generic file
it.each(["png", "jpg", "gif", "webp"] as const)("a %s shows as a thumbnail", (kind) => {
  render(<AttachmentCard attachment={attachment(kind)} />);
  expect(screen.getByRole("img", { name: `Board.${kind}` })).toHaveAttribute("src", "/file_1");
});

// fails if: a document tries to load as an image
it("a document shows as a card, without an image", () => {
  render(<AttachmentCard attachment={attachment("pdf")} />);
  expect(screen.queryByRole("img")).toBeNull();
  expect(screen.getByRole("link", { name: "Board.pdf" })).toHaveTextContent("PDF · 2 KB");
});
