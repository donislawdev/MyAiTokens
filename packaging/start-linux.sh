#!/bin/sh
# Starts the app with the Node.js that comes with it. A link to this file works too, for example from a folder of PATH.
here=$(dirname -- "$(readlink -f -- "$0")")
if [ ! -x "$here/runtime/node" ] || [ ! -f "$here/app/server.ts" ]; then
  printf '\nMy AI Tokens could not start, because the files it needs are not beside it.\nKeep this program in the folder that you extracted. From another place, use a link to it.\n\n' >&2
  exit 1
fi
exec "$here/runtime/node" --disable-warning=ExperimentalWarning "--env-file-if-exists=$here/.env" "$here/app/server.ts" "$@"
