#!/usr/bin/env bash
# #1043: how each Attendee service starts, by its argument or by ATTENDEE_ROLE (the image's default command), so local (compose) and staging (Railway) run the same two:
#   control  the API and dashboard, the scheduler of invited bots and the short tasks (webhooks, captions); light.
#   bots     the bots themselves: one per process, a fresh process (and Chrome) for each, never a second one reserved
#            behind a call in progress. This is the one that scales, one replica per concurrent call.
set -euo pipefail

case "${1:-${ATTENDEE_ROLE:-}}" in
  control)
    python manage.py migrate --noinput
    python /agora/bootstrap.py
    celery -A attendee worker -l INFO -Q short --concurrency=4 &
    python manage.py run_scheduler &
    gunicorn attendee.wsgi --bind "[::]:${PORT:-8000}" --workers 2 --timeout 120 &
    # One of the three stopping stops the container, so the platform restarts it whole.
    wait -n
    exit 1
    ;;
  bots)
    exec celery -A attendee worker -l INFO --concurrency=1 --prefetch-multiplier=1 -O fair --max-tasks-per-child=1
    ;;
  *)
    echo "usage: start.sh control|bots (or ATTENDEE_ROLE=control|bots)" >&2
    exit 2
    ;;
esac
