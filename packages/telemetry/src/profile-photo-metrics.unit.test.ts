import { expect, it } from "vitest";
import { recordProfilePhoto } from "./profile-photo-metrics.ts";
import { recordMetricsInMemory } from "./testing/metrics.ts";

const counted = recordMetricsInMemory();

// fails if: a profile photo fetched at a login is not counted by provider and result, or the count carries a person,
// the photo or anything else (ADR-0014)
it("each profile photo fetched is counted by provider and result, and by nothing else", async () => {
  recordProfilePhoto("google", "stored");
  recordProfilePhoto("google", "stored");
  recordProfilePhoto("microsoft", "failed");

  expect(await counted("agora.profile_photo.fetched")).toEqual([
    {
      meter: "@agora/telemetry",
      unit: "{photo}",
      description: "Profile photos fetched from the provider at a login, by provider and result",
      points: [
        { attributes: { "agora.profile_photo.provider": "google", "agora.profile_photo.result": "stored" }, value: 2 },
        {
          attributes: { "agora.profile_photo.provider": "microsoft", "agora.profile_photo.result": "failed" },
          value: 1,
        },
      ],
    },
  ]);
});
