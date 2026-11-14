# #1043: small fixes to Attendee (ELv2, pinned commit c02b5bc) applied when its containers start, until they reach a
# release. Each replacement is exact and idempotent; one that no longer matches stops the container, so a new Attendee
# commit is never patched blindly.
import pathlib
import sys

BOTS = pathlib.Path("/attendee/bots")

PATCHES = [
    (
        # The Meet settings dialog's close button is often covered right after the captions language is chosen; a
        # plain click raises ElementNotInteractableException and the whole join starts over. Click by JavaScript then.
        "close button with a forceful fallback",
        BOTS / "google_meet_bot_adapter/google_meet_ui_methods.py",
        '''        logger.info("Clicking the close button")
        self.click_element(close_button, "close_button")

    def click_leave_button(self):''',
        '''        logger.info("Clicking the close button")
        self.click_element_with_fallback_to_forceful_click(close_button, "close_button")

    def click_leave_button(self):''',
    ),
    (
        # Blocked by Google repeatedly, Attendee recreates the bot's Kubernetes pod. We run bots as Celery tasks, where
        # that restart fails and leaves the bot joining forever: end it as a fatal error instead, so Agora hears it.
        "blocked by the platform ends the bot outside Kubernetes",
        BOTS / "bot_controller/bot_controller.py",
        '''            logger.info("Received message that we were blocked by platform repeatedly, so recreating pod")
            restart_bot_pod.apply_async(''',
        '''            logger.info("Received message that we were blocked by platform repeatedly; no pods here, so ending the bot")
            BotEventManager.create_event(
                bot=self.bot_in_db,
                event_type=BotEventTypes.FATAL_ERROR,
                event_sub_type=BotEventSubTypes.FATAL_ERROR_UI_ELEMENT_NOT_FOUND,
                event_metadata={"blocked_by_platform_repeatedly": True},
            )
            self.cleanup()
            return
            restart_bot_pod.apply_async(''',
    ),
]

# #1043 (voice latency): the bots open their realtime audio socket to Agora's API, which in development is plain HTTP
# on the host (host.docker.internal). Attendee accepts only wss://; ws:// is allowed only where the compose of local
# development sets AGORA_ALLOW_WS_AUDIO=true. Staging does not set it and keeps wss://.
PATCHES.append(
    (
        "ws:// audio sockets in development only",
        pathlib.Path("/attendee/bots/serializers.py"),
        """                    if not audio_url.lower().startswith("wss://"):
                        raise serializers.ValidationError({audio_type: {"url": "URL must start with wss://"}})""",
        """                    # agora-patch: ws:// only in Agora's local development (AGORA_ALLOW_WS_AUDIO=true).
                    insecure_allowed = os.environ.get("AGORA_ALLOW_WS_AUDIO") == "true" and audio_url.lower().startswith("ws://")
                    if not audio_url.lower().startswith("wss://") and not insecure_allowed:
                        raise serializers.ValidationError({audio_type: {"url": "URL must start with wss://"}})""",
    )
)

OLD_CAPTION = '        caption_id = str(caption_data["captionId"])\n        device_id = caption_data["deviceId"]\n        key = f"{device_id}:{caption_id}"\n'
NEW_CAPTION = '        caption_id = str(caption_data["captionId"])\n        # agora-patch: Meet\'s v2 captions sometimes come without the speaker\'s device; reuse the one seen for the same\n        # caption, or skip it, instead of a KeyError that takes down the connection that brings every caption.\n        speakers = self.__dict__.setdefault("agora_device_by_caption", {})\n        device_id = caption_data.get("deviceId") or speakers.get(caption_id)\n        if device_id is None:\n            return\n        caption_data["deviceId"] = device_id\n        speakers[caption_id] = device_id\n        key = f"{device_id}:{caption_id}"\n'

for manager in ("closed_caption_manager.py", "grouped_closed_caption_manager.py"):
    PATCHES.append(
        (
            f"a caption without its speaker is skipped ({manager})",
            BOTS / "bot_controller" / manager,
            OLD_CAPTION,
            NEW_CAPTION,
        )
    )

for name, path, old, new in PATCHES:
    text = path.read_text()
    if new in text:
        print(f"[agora-patch] already applied: {name}")
    elif old in text:
        path.write_text(text.replace(old, new, 1))
        print(f"[agora-patch] applied: {name}")
    else:
        print(f"[agora-patch] the code to patch changed ({name}); review docker/attendee/patch.py", file=sys.stderr)
        sys.exit(1)
