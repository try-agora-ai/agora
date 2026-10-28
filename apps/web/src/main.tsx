import "./lib/zod-config.ts";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App.tsx";
import { reportRenderError } from "./components/agora/render-boundary.tsx";
import { createApiClient, sendHeartbeat, sendTyping } from "./lib/api.ts";
import { createRealtime } from "./lib/realtime.ts";

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root element");

const client = createApiClient();
const realtime = createRealtime({
  signals: {
    heartbeat: (streamId, rooms) => sendHeartbeat(client, streamId, rooms),
    typing: (roomId, typing) => void sendTyping(client, roomId, typing),
  },
});

createRoot(root, { onCaughtError: reportRenderError }).render(
  <StrictMode>
    <App client={client} realtime={realtime} />
  </StrictMode>,
);
