import { Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { type ApiClient, fetchAgents } from "@/lib/api.ts";

type Props = {
  client: ApiClient;
  /** Opens the editor of a new agent. */
  onCreate: () => void;
};

/**
 * #647: "Create your first agent", in an empty state of Work, while the workspace has no agent and the server says the
 * person may create one (`canCreate`). Read when the empty state shows; a failed reading leaves it out, since the empty
 * state already offers a way on.
 */
export function FirstAgentButton({ client, onCreate }: Props) {
  const [offered, setOffered] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void fetchAgents(client, controller.signal).then((result) => {
      if (!controller.signal.aborted)
        setOffered(result.ok && result.value.canCreate && result.value.agents.length === 0);
    });
    return () => controller.abort();
  }, [client]);

  if (!offered) return null;
  return (
    <Button variant="outline" onClick={onCreate}>
      <Plus aria-hidden />
      Create your first agent
    </Button>
  );
}
