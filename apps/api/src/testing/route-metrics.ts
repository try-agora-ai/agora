import { routeMetricsToTests } from "@agora/telemetry/testing/metrics";

// #819: before any test file records a metric; see routeMetricsToTests.
routeMetricsToTests();
