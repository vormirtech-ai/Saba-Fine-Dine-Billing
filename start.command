#!/bin/sh
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "Saba needs Node.js 22.13 or newer. Install it from https://nodejs.org and try again."
  exit 1
fi
echo "Keep this window open while you use Saba. Open the address shown below."
exec node server/main.js
