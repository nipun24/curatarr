#!/bin/sh
# Maintenance commands: docker exec curatarr curatarr reset-password alice
if [ "$(id -u)" = "0" ]; then exec su-exec "$PUID:$PGID" node /app/dist/server/cli.js "$@"; fi
exec node /app/dist/server/cli.js "$@"
