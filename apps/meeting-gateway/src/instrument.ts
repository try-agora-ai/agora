// Loaded with `node --import` before the service (ADR-0033), as in the other services. Without an OTLP endpoint it
// starts nothing.
import { startTelemetry } from "@agora/telemetry";
import { loadTelemetryConfig } from "./config.ts";

if (loadTelemetryConfig().enabled) startTelemetry({ serviceName: "agora-meeting-gateway" });
