#!/usr/bin/env bash
set -euo pipefail

host=hetzner-n8n
remote=/opt/three-keys
port=3100

if [[ ${1:-} == rollback ]]; then
  ssh "$host" "set -euo pipefail; test -d '$remote/web.prev'; mv '$remote/web' '$remote/web.failed'; mv '$remote/web.prev' '$remote/web'; systemctl restart three-keys-web"
  exit 0
fi
if [[ ${1:-} == init ]]; then
  ssh "$host" "set -euo pipefail; id tk-web >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin tk-web; install -d -m 700 -o tk-web -g tk-web /var/lib/three-keys/web; install -d -m 500 -o tk-web -g tk-web /etc/three-keys/keys/web"
  exit 0
fi

[[ -z $(git status --porcelain) ]] || { echo "working tree must be clean" >&2; exit 1; }
pnpm check
pnpm --filter @three-keys/web build
git archive HEAD | ssh "$host" "set -euo pipefail; rm -rf '$remote/web.new'; install -d -m 755 '$remote/web.new'; tar -x -C '$remote/web.new'"
tar -C apps/web/public -cf - dist | ssh "$host" "set -euo pipefail; tar -x -C '$remote/web.new/apps/web/public'"
ssh "$host" "set -euo pipefail; export PATH=/opt/three-keys/node/bin:\$PATH; export COREPACK_ENABLE_DOWNLOAD_PROMPT=0; corepack pnpm --dir '$remote/web.new' install --frozen-lockfile; mv '$remote/web' '$remote/web.prev'; mv '$remote/web.new' '$remote/web'; install -m 644 '$remote/web/deploy/deve/three-keys-web.service' /etc/systemd/system/three-keys-web.service; systemctl daemon-reload; systemctl restart three-keys-web"

deadline=$((SECONDS + 120))
while (( SECONDS < deadline )); do
  if curl --fail --silent --show-error "http://172.20.0.1:${port}/api/time" >/dev/null; then
    curl --silent --show-error "<DEMO_URL>/api/health" || true
    exit 0
  fi
  sleep 2
done
echo "web smoke check timed out" >&2
exit 1
