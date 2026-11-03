import { routeMetricsToTests } from "@agora/telemetry/testing/metrics";

// #819: before any test file records a metric, in the packages whose tests read them; see routeMetricsToTests.
routeMetricsToTests();
