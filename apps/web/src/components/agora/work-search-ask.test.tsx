import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { WorkSearchResults } from "./work-search.tsx";

// "Ask Atlas: …" in Work's search asks the agent; "Ask At" offers the agents to pick.

const ATLAS = { id: "agent_1", name: "Atlas", metis: false };
const METIS = { id: "metis", name: "Metis", metis: true };

// fails if: the offer to ask does not hand the agent and the text, or picking an agent does not hand it
it("asks the agent the text, or offers the agents while the name is typed", async () => {
  const onAsk = vi.fn();
  const onPickAgent = vi.fn();
  const { rerender } = render(
    <WorkSearchResults
      query="Ask Atlas: sum up the launch"
      results={{ rooms: [], messages: [] }}
      onOpenRoom={() => undefined}
      ask={{ kind: "ask", agent: ATLAS, text: "sum up the launch" }}
      onAsk={onAsk}
      onPickAgent={onPickAgent}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /^Ask Atlas\s*·\s*sum up the launch$/ }));
  expect(onAsk).toHaveBeenCalledWith(ATLAS, "sum up the launch");

  rerender(
    <WorkSearchResults
      query="Ask"
      results={{ rooms: [], messages: [] }}
      onOpenRoom={() => undefined}
      ask={{ kind: "pick", agents: [METIS, ATLAS] }}
      onAsk={onAsk}
      onPickAgent={onPickAgent}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Ask Atlas…" }));
  expect(onPickAgent).toHaveBeenCalledWith(ATLAS);
});

// fails if: the search's results offer no way to the search page
it("leads to the search page with filters", async () => {
  const onSeeAllMessages = vi.fn();
  render(
    <WorkSearchResults
      query="launch"
      results={{ rooms: [], messages: [] }}
      onOpenRoom={() => undefined}
      onSeeAllMessages={onSeeAllMessages}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Search all messages, with filters" }));
  expect(onSeeAllMessages).toHaveBeenCalledTimes(1);
});
