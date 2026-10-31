import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { HistoryLoader } from "./history-loader.tsx";

// fails if: the line of an older page shows the opening's skeleton instead, as the opening's since (#471) is read
it("an older page says Loading earlier messages…, not the opening's skeleton", () => {
  render(<HistoryLoader kind="earlier" />);

  expect(screen.getByRole("status")).toHaveTextContent("Loading earlier messages…");
  expect(screen.queryByRole("status", { name: "Loading messages" })).toBeNull();
});
