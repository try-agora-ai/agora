import { type ComponentProps, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import { reportRenderError } from "./components/agora/render-boundary.tsx";
import { fetchMe } from "./lib/api.ts";

export function mountApp(element: HTMLElement, props: ComponentProps<typeof App>) {
  const session = fetchMe(props.client);
  const root = createRoot(element, { onCaughtError: reportRenderError });
  root.render(
    <StrictMode>
      <App {...props} initialSession={session} />
    </StrictMode>,
  );
  return root;
}
