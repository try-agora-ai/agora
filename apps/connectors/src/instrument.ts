// Loaded with `node --import` before the service (ADR-0033), as in the API: the pg instrumentation patches pg as it
// loads, so it must be in place first. Without an OTLP endpoint it starts nothing.
import { startTelemetry } from "@agora/telemetry";
import { loadTelemetryConfig } from "./config.ts";

if (loadTelemetryConfig().enabled) startTelemetry({ serviceName: "agora-connectors" });
