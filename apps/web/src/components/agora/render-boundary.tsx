import { Component, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { AuthHeader, AuthPage } from "./auth-page.tsx";

/** The root's caught-error handler replaces React's default, which prints the error and may expose message text. */
export function reportRenderError() {
  reportError(new Error("Agora render failed."));
}

export class RenderBoundary extends Component<{ children: ReactNode; scope: "app" | "message" }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    if (this.props.scope === "message") {
      return (
        <p role="alert" className="text-13 text-muted-foreground">
          This message could not be displayed.
        </p>
      );
    }
    return (
      <AuthPage>
        <AuthHeader title="Something went wrong">Reload to continue.</AuthHeader>
        <Button onClick={() => window.location.reload()}>Reload</Button>
      </AuthPage>
    );
  }
}
