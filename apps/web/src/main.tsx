import "./lib/zod-config.ts";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App.tsx";
import { createApiClient } from "./lib/api.ts";
import { createRealtime } from "./lib/realtime.ts";

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root element");

createRoot(root).render(
  <StrictMode>
    <App client={createApiClient()} realtime={createRealtime()} />
  </StrictMode>,
);
