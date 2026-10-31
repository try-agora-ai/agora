import { Component, lazy, type ReactNode, Suspense } from "react";

// #706: the page of a render that failed is a chunk of its own, out of the entry, downloaded as the entry runs: a
// render that fails later must not wait for the network, nor find a chunk a deploy took away.
const crashed = import("./app-crashed.tsx");
const AppCrashed = lazy(() => crashed.then((module) => ({ default: module.AppCrashed })));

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
      <Suspense fallback={null}>
        <AppCrashed />
      </Suspense>
    );
  }
}
