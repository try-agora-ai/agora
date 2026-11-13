# #1043: makes sure Attendee has the project Agora uses, with the API key and webhook secret Agora was given, from
# AGORA_ATTENDEE_API_KEY and AGORA_ATTENDEE_WEBHOOK_SECRET (base64). Runs at every start of the control service; it
# changes nothing when they are already there. Without the two variables, it does nothing (local `calls:up` creates
# them through the shell instead).
import base64
import hashlib
import os
import sys

# Run from /agora: Attendee's code is in the working directory, which a script's path does not include.
sys.path.insert(0, os.getcwd())

import django  # noqa: E402

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "attendee.settings.production")
django.setup()

from cryptography.fernet import Fernet  # noqa: E402
from django.conf import settings  # noqa: E402

from accounts.models import Organization  # noqa: E402
from bots.models import ApiKey, Project, WebhookSecret  # noqa: E402

key = os.getenv("AGORA_ATTENDEE_API_KEY")
secret = os.getenv("AGORA_ATTENDEE_WEBHOOK_SECRET")
if key and secret:
    org, _ = Organization.objects.get_or_create(name="Agora")
    project, _ = Project.objects.get_or_create(name="Agora", organization=org)
    key_hash = hashlib.sha256(key.encode()).hexdigest()
    if not ApiKey.objects.filter(key_hash=key_hash).exists():
        ApiKey(project=project, name="agora", key_hash=key_hash).save()
    raw = base64.b64decode(secret)
    stored = project.webhook_secrets.first()
    if stored is None or stored.get_secret() != raw:
        project.webhook_secrets.all().delete()
        WebhookSecret(project=project, _secret=Fernet(settings.CREDENTIALS_ENCRYPTION_KEY).encrypt(raw)).save()
    print("[agora-bootstrap] project, API key and webhook secret in place")
