#!/usr/bin/env bash
#
# Bundle the Worker under test (vite.config.ts: src/worker.ts and src/smtp.ts with every
# dependency inlined, since workerd resolves no node_modules) and run its `test`
# handlers in the real Workers runtime. A missing workerd binary is a failure,
# never a skip: this is the only gate that runs the packages where the
# consuming applications deploy them.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"

missing() {
  echo "tests/workerd: no workerd binary ($1); the Workers runtime test cannot run" >&2
  exit 1
}

# The `workerd` package resolves its platform binary on import and throws
# when the `@cloudflare/workerd-<platform>` optional dependency is absent.
workerd="$(node -p "require('workerd').default" 2>/dev/null)" ||
  missing "the workerd package could not resolve one for this platform"
[ -x "$workerd" ] || missing "'$workerd' is not executable"

rm -rf .build
vp pack

# A certificate for `localhost` that only this run's workerd trusts.
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 1 \
  -subj "/CN=localhost" -addext "subjectAltName=DNS:localhost" \
  -keyout .build/key.pem -out .build/cert.pem 2>/dev/null

# The server prints its ports once it listens, then holds the pipe open.
exec 3< <(exec node smtpServer.js .build/cert.pem .build/key.pem)
server=$!
trap 'kill "$server"' EXIT
read -r SMTP_PORT SMTPS_PORT REPORT_PORT <&3
export SMTP_PORT SMTPS_PORT REPORT_PORT

"$workerd" test config.capnp --verbose
