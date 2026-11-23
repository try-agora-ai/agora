ALTER TABLE "call" DROP CONSTRAINT "call_platform_check";--> statement-breakpoint
ALTER TABLE "call" DROP CONSTRAINT "call_meeting_url_check";--> statement-breakpoint
ALTER TABLE "call" ADD CONSTRAINT "call_platform_check" CHECK ("call"."platform" in ('google_meet', 'livekit', 'zoom', 'teams'));--> statement-breakpoint
ALTER TABLE "call" ADD CONSTRAINT "call_meeting_url_check" CHECK (("call"."platform" <> 'livekit') = ("call"."meeting_url" is not null));