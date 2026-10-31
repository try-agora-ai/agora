import { Button } from "@/components/ui/button";
import { AuthHeader, AuthPage } from "./auth-page.tsx";

/** What the page shows when it could not render (`RenderBoundary`, scope app); #706, in a chunk of its own. */
export function AppCrashed() {
  return (
    <AuthPage>
      <AuthHeader title="Something went wrong">Reload to continue.</AuthHeader>
      {/* The page's own address, opened again: a reload, without a script. */}
      <Button asChild>
        <a href={window.location.href}>Reload</a>
      </Button>
    </AuthPage>
  );
}
