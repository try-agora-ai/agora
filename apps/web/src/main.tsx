import "./lib/zod-config.ts";
import "./index.css";
import { createApiClient, sendHeartbeat, sendTyping } from "./lib/api.ts";
import { createRealtime } from "./lib/realtime.ts";
import { mountApp } from "./mount-app.tsx";

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root element");

const client = createApiClient();
const realtime = createRealtime({
  signals: {
    heartbeat: (streamId, rooms) => sendHeartbeat(client, streamId, rooms),
    typing: (roomId, typing) => void sendTyping(client, roomId, typing),
  },
});

mountApp(root, { client, realtime });
