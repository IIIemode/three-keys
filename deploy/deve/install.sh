#!/usr/bin/env bash
set -euo pipefail

if [[ ${EUID} -ne 0 ]]; then echo "run as root" >&2; exit 1; fi
NODE_VERSION="v24.23.0"
NODE_ARCHIVE="node-${NODE_VERSION}-linux-x64.tar.xz"
NODE_BASE="https://nodejs.org/dist/${NODE_VERSION}"
APP="/opt/three-keys/app"
DEPS_ONLY=false
if [[ ${1:-} == "--deps-only" ]]; then
  DEPS_ONLY=true
  APP=${2:-}
  [[ -n ${APP} ]] || { echo "usage: install.sh [--deps-only /path/to/app]" >&2; exit 1; }
elif [[ $# -gt 0 ]]; then
  APP=$1
fi
workdir=""
usage_out=""
cleanup() {
  [[ -z ${workdir} ]] || rm -rf -- "${workdir}"
  [[ -z ${usage_out} ]] || rm -f -- "${usage_out}"
}
trap cleanup EXIT

for name in claude gpt gemini proposer; do
  id "tk-${name}" >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin "tk-${name}"
done
install -d -m 755 -o root -g root /opt/three-keys /var/lib/three-keys /etc/three-keys /etc/three-keys/keys
for name in claude gpt gemini proposer; do
  install -d -m 700 -o "tk-${name}" -g "tk-${name}" "/var/lib/three-keys/${name}"
done
for name in claude gpt gemini; do
  install -d -m 500 -o "tk-${name}" -g "tk-${name}" "/etc/three-keys/keys/${name}"
done
[[ -d ${APP} ]] || { echo "${APP} is missing; deploy tracked sources with git archive first" >&2; exit 1; }
chmod -R a+rX "${APP}"
if [[ ! -x /opt/three-keys/node/bin/node ]]; then
  workdir=$(mktemp -d)
  curl --fail --silent --show-error --location "${NODE_BASE}/${NODE_ARCHIVE}" -o "${workdir}/${NODE_ARCHIVE}"
  curl --fail --silent --show-error --location "${NODE_BASE}/SHASUMS256.txt" -o "${workdir}/SHASUMS256.txt"
  (cd "${workdir}" && grep "  ${NODE_ARCHIVE}$" SHASUMS256.txt | sha256sum --check --status -)
  rm -rf /opt/three-keys/node
  tar -xJf "${workdir}/${NODE_ARCHIVE}" -C /opt/three-keys
  mv "/opt/three-keys/node-${NODE_VERSION}-linux-x64" /opt/three-keys/node
fi
export PATH=/opt/three-keys/node/bin:$PATH
export COREPACK_ENABLE_DOWNLOAD_PROMPT=0
export CI=true
corepack pnpm --dir "${APP}" install --frozen-lockfile
if [[ ${DEPS_ONLY} == true ]]; then exit 0; fi
# Paid API keys: a regular root-owned file readable by root only, or the agents would share it with every local user.
for name in fal.env openai.env; do
  file="/etc/three-keys/${name}"
  [[ -f ${file} && ! -L ${file} ]] || { echo "missing ${file}" >&2; exit 1; }
  [[ $(stat -c '%U %a' "${file}") =~ ^root\ [46]00$ ]] || { echo "${file} must be owned by root with mode 600 or 400" >&2; exit 1; }
done
# The proposer's operator key, same rule. push-keys.sh writes it after the first install, so only a present file is checked;
# without it the proposer unit refuses to start (its EnvironmentFile is required).
file="/etc/three-keys/proposer.env"
if [[ -e ${file} || -L ${file} ]]; then
  [[ -f ${file} && ! -L ${file} ]] || { echo "${file} must be a regular file" >&2; exit 1; }
  [[ $(stat -c '%U %a' "${file}") =~ ^root\ [46]00$ ]] || { echo "${file} must be owned by root with mode 600 or 400" >&2; exit 1; }
fi
ln -sfn fal.env /etc/three-keys/claude.llm.env
ln -sfn fal.env /etc/three-keys/gemini.llm.env
ln -sfn openai.env /etc/three-keys/gpt.llm.env
install -m 644 "${APP}/deploy/deve/three-keys-agent@.service" /etc/systemd/system/three-keys-agent@.service
install -m 644 "${APP}/deploy/deve/three-keys-proposer.service" /etc/systemd/system/three-keys-proposer.service
systemctl daemon-reload
unexpected=$(find "${APP}" \( -name '*.key' -o -name '.env*' \) ! -name '.env.example' -print)
[[ -z ${unexpected} ]] || { echo "unexpected secret-like files in app" >&2; exit 1; }
usage_out=$(mktemp)
if runuser -u tk-claude -- /opt/three-keys/node/bin/node --experimental-transform-types --import /opt/three-keys/app/scripts/setup/ts-resolve.mjs /opt/three-keys/app/apps/agent/src/main.ts >"${usage_out}" 2>&1; then
  echo "agent usage check unexpectedly succeeded" >&2; exit 1
fi
grep -q '^usage:' "${usage_out}" || { echo "agent usage check did not print usage" >&2; exit 1; }
