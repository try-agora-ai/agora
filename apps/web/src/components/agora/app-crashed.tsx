import { Button } from "@/components/ui/button";
import { AuthHeader, AuthPage } from "./auth-page.tsx";

/** What the page shows when it could not render (`RenderBoundary`, scope app); #706, in a chunk of its own. */
export function AppCrashed() {
  return (
    <AuthPage>
      <AuthHeader title="Something went wrong">Reload to continue.</AuthHeader>
      <Button onClick={() => window.location.reload()}>Reload</Button>
    </AuthPage>
  );
}
