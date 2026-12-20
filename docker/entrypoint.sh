#!/bin/sh
# Started as root, hands /config to PUID:PGID and drops to that user. Started with "user:" set, runs as it is.
set -e
if [ "$(id -u)" = "0" ]; then
  if [ "$(stat -c '%u:%g' /config)" != "$PUID:$PGID" ]; then
    chown -R "$PUID:$PGID" /config || echo "Could not change the owner of /config; continuing" >&2
  fi
  exec su-exec "$PUID:$PGID" "$@"
fi
exec "$@"
