#!/usr/bin/env bash
# Runs the integration tests against Radicale and SabreDAV, each started here
# with an empty store and stopped again. Needs uv or pipx, PHP with pdo_sqlite,
# and Composer.
set -uo pipefail
cd "$(dirname "$0")/../.."

work=$(mktemp -d)
trap 'kill $(jobs -p) 2>/dev/null; wait 2>/dev/null; rm -rf "$work"' EXIT

# The users of `sabre/server.php` and `servers.test.ts`.
printf '%s\n' me:secret you:secret > "$work/users"

radicale=(--hosts 127.0.0.1:5232 --storage-filesystem-folder "$work/radicale"
  --auth-type htpasswd --auth-htpasswd-filename "$work/users" --auth-htpasswd-encryption plain)
if command -v uvx > /dev/null; then
  uvx radicale@3.9.4 "${radicale[@]}" > "$work/radicale.log" 2>&1 &
else
  pipx run --spec radicale==3.9.4 radicale "${radicale[@]}" > "$work/radicale.log" 2>&1 &
fi

composer install --working-dir tests/integration/sabre --no-interaction --no-plugins --no-scripts \
  --quiet || exit 1
SABRE_DB="$work/sabre.sqlite" php -S 127.0.0.1:5233 tests/integration/sabre/server.php \
  > "$work/sabre.log" 2>&1 &

failed=0
for server in radicale:5232 sabre:5233; do
  url="http://127.0.0.1:${server#*:}/"
  echo "== ${server%:*}"
  curl --silent --output /dev/null --retry 60 --retry-delay 1 --retry-connrefused "$url"
  if ! DAV_URL="$url" vp test run --root . --config tests/integration/vite.config.ts; then
    failed=1
    tail -n 50 "$work/${server%:*}.log"
  fi
done
exit "$failed"
