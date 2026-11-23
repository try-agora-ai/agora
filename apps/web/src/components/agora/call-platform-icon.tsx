import type { CallPlatform } from "@agora/contracts";
import { Phone, Video } from "lucide-react";
import { cn } from "@/lib/utils.ts";

/**
 * #1293: a call's icon, by where it happens: a phone for the Room's own call, a camera for an external meeting. An unknown platform (its start not loaded yet) gets the phone, the icon of any call.
 */
export function CallPlatformIcon({ platform, className }: { platform: CallPlatform | null; className?: string }) {
  const Icon = platform === null || platform === "livekit" ? Phone : Video;
  return (
    <Icon
      aria-hidden
      data-platform={platform ?? undefined}
      className={cn("size-4 shrink-0 text-muted-foreground", className)}
    />
  );
}
