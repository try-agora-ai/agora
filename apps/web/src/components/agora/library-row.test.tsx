import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { LibraryRow } from "./library-row.tsx";

// fails if: empty metadata adds gaps to the accessible description or present metadata/columns are omitted
it.each([
  { metadata: "", columns: false, expected: "Useful knowledge" },
  { metadata: "", columns: true, expected: "Useful knowledge Access: Open to everyone" },
  { metadata: "Maintained by Bruno", columns: false, expected: "Useful knowledge Maintained by Bruno" },
  {
    metadata: "Maintained by Bruno",
    columns: true,
    expected: "Useful knowledge Maintained by Bruno Access: Open to everyone",
  },
])("describes a Library row as $expected", ({ metadata, columns, expected }) => {
  render(
    <LibraryRow
      title="Docs"
      description="Useful knowledge"
      metadata={metadata}
      columns={columns ? <span>Access: Open to everyone</span> : null}
      icon={<span aria-hidden />}
      onOpen={() => undefined}
    />,
  );
  expect(screen.getByRole("button", { name: "Docs" })).toHaveAccessibleDescription(expected);
});
// fails if: legacy rows with no optional metadata lose their original accessible description
it("keeps a legacy row's original description", () => {
  render(
    <LibraryRow title="Docs" description="Useful knowledge" icon={<span aria-hidden />} onOpen={() => undefined} />,
  );
  expect(screen.getByRole("button", { name: "Docs" })).toHaveAccessibleDescription("Useful knowledge");
});
