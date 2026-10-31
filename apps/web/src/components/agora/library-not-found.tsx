import { FileQuestion } from "lucide-react";
import { Button } from "@/components/ui/button";
import { WorkEmptyState } from "./work-empty-state.tsx";

/**
 * "Page not found" of a Library page, for an address that names nothing the person can see. The sentence and the
 * button name the same place to go back to, from one value (#429, consistency audit finding 12).
 */
export function LibraryNotFound({ destination, onBack }: { destination: string; onBack: () => void }) {
  return (
    <div className="flex h-svh flex-col items-center justify-center px-7">
      <WorkEmptyState
        icon={FileQuestion}
        title="Page not found"
        description={`Check the address, or go back to ${destination}.`}
      >
        <Button variant="outline" onClick={onBack}>
          {`Go to ${destination}`}
        </Button>
      </WorkEmptyState>
    </div>
  );
}
