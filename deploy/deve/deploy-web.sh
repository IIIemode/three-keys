#!/usr/bin/env bash
# Releases the public web room to hetzner-n8n. Run from the Mac, from a clean checkout:
#   deploy-web.sh init       once: user tk-web and its directories (idempotent)
#   deploy-web.sh [deploy]   gate locally, ship /opt/three-keys/web.new, swap, restart, smoke-check
#   deploy-web.sh rollback   swap web.prev back in and restart
# The web release lives apart from the agent tree (/opt/three-keys/app); the client is built here, never on the server.
set -euo pipefail

host=hetzner-n8n
remote=/opt/three-keys
service=three-keys-web

die() { echo "$*" >&2; exit 1; }

# Remote checks answer yes or no on stdout; the exit code of ssh itself never decides.
remote_yes() {
  local answer
  answer=$(ssh "$host" "if $1; then echo yes; else echo no; fi")
  [[ $answer == yes ]]
}

init() {
  ssh "$host" bash -s <<'REMOTE'
set -euo pipefail
if ! id tk-web >/dev/null 2>&1; then
  useradd --system --no-create-home --shell /usr/sbin/nologin tk-web
fi
install -d -m 755 -o root -g root /opt/three-keys /var/lib/three-keys /etc/three-keys /etc/three-keys/keys
install -d -m 700 -o tk-web -g tk-web /var/lib/three-keys/web
install -d -m 500 -o tk-web -g tk-web /etc/three-keys/keys/web
echo "init done"
REMOTE
}

# Public settings come from the committed config, so the smoke check cannot drift from what the server runs.
read_config() {
  local line
  line=$(node -e 'const c = JSON.parse(require("node:fs").readFileSync("deploy/web.json", "utf8")); console.log([c.bindHost, c.bindPort, c.publicUrl].join(" "))')
  read -r bind_host bind_port public_url <<<"$line"
  [[ -n $bind_host && -n $bind_port && $public_url == https://* ]] || die "deploy/web.json has no usable bindHost, bindPort and https publicUrl"
}

smoke() {
  read_config
  local deadline=$((SECONDS + 120)) internal=no body status
  while (( SECONDS < deadline )); do
    if [[ $internal == no ]]; then
      if remote_yes "curl --fail --silent --max-time 5 http://${bind_host}:${bind_port}/api/time >/dev/null"; then
        internal=yes; echo "internal /api/time answers on ${bind_host}:${bind_port}"
      fi
    fi
    if [[ $internal == yes ]]; then
      body=$(curl --silent --max-time 10 --write-out $'\n%{http_code}' "${public_url}/api/health" || true)
      status=${body##*$'\n'}
      echo "public /api/health -> ${status}: ${body%$'\n'*}"
      # A 200 alone is not proof: a placeholder site or a stale proxy also answers 200.
      if [[ $status == 200 && ${body%$'\n'*} == '{"ok":true,'* ]]; then echo "smoke check passed"; return 0; fi
    fi
    sleep 5
  done
  die "smoke check failed after 120 s (internal ${internal}); the health body above names the failing check. Roll back with: deploy-web.sh rollback"
}

deploy() {
  [[ -z $(git status --porcelain) ]] || die "working tree must be clean"
  pnpm check
  pnpm --filter @three-keys/web build
  [[ -s apps/web/public/dist/client.js ]] || die "client build is missing"
  remote_yes "id tk-web >/dev/null 2>&1" || die "user tk-web is missing: run deploy-web.sh init"
  remote_yes "test -f /etc/three-keys/keys/web/hedera.key" || die "sponsor key is missing: run push-keys.sh web"
  remote_yes "test -x ${remote}/node/bin/node" || die "shared Node is missing under ${remote}/node (install.sh)"

  git archive HEAD | ssh "$host" "set -euo pipefail; rm -rf '${remote}/web.new'; install -d -m 755 '${remote}/web.new'; tar -x -C '${remote}/web.new'"
  tar -C apps/web/public -cf - dist | ssh "$host" "set -euo pipefail; tar -x -C '${remote}/web.new/apps/web/public'"
  ssh "$host" bash -s -- "$remote" <<'REMOTE'
set -euo pipefail
remote=$1
export PATH=${remote}/node/bin:$PATH COREPACK_ENABLE_DOWNLOAD_PROMPT=0 CI=true
corepack pnpm --dir "${remote}/web.new" install --frozen-lockfile
chmod -R a+rX "${remote}/web.new"
if [[ -d ${remote}/web ]]; then
  rm -rf "${remote}/web.prev"
  mv "${remote}/web" "${remote}/web.prev"
fi
mv "${remote}/web.new" "${remote}/web"
install -m 644 "${remote}/web/deploy/deve/three-keys-web.service" /etc/systemd/system/three-keys-web.service
systemctl daemon-reload
systemctl enable three-keys-web >/dev/null 2>&1
systemctl restart three-keys-web
REMOTE
  smoke
}

rollback() {
  remote_yes "test -d ${remote}/web.prev" || die "no ${remote}/web.prev to roll back to"
  ssh "$host" bash -s -- "$remote" <<'REMOTE'
set -euo pipefail
remote=$1
rm -rf "${remote}/web.failed"
mv "${remote}/web" "${remote}/web.failed"
mv "${remote}/web.prev" "${remote}/web"
systemctl restart three-keys-web
REMOTE
  smoke
}

case ${1:-deploy} in
  init) init ;;
  deploy) deploy ;;
  rollback) rollback ;;
  *) die "usage: deploy-web.sh [init|deploy|rollback]" ;;
esac
