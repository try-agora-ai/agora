ALTER TABLE "call" DROP CONSTRAINT "call_platform_check";--> statement-breakpoint
ALTER TABLE "call" ALTER COLUMN "meeting_url" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "call" ADD CONSTRAINT "call_meeting_url_check" CHECK (("call"."platform" = 'google_meet') = ("call"."meeting_url" is not null));--> statement-breakpoint
ALTER TABLE "call" ADD CONSTRAINT "call_platform_check" CHECK ("call"."platform" in ('google_meet', 'livekit'));