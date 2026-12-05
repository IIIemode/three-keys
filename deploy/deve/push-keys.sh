#!/usr/bin/env bash
set -euo pipefail

key_root="${HOME}/.config/three-keys/keys"
# Every secret leaves this machine only from a regular file of this user, unreadable to others (same rule as the agent's start).
safe() {
  local f=$1 mode= uid=
  # `ls -ln` reads the same on macOS and Linux: type and mode bits first, numeric owner third (a link shows as l).
  [[ -f $f ]] && read -r mode _ uid _ < <(ls -ln "$f")
  if [[ ${mode:0:1} != - || ${mode:4:6} != ------ || $uid != "$(id -u)" ]]; then
    echo "STOP: $f must be a regular file owned by this user with mode 600" >&2; exit 1
  fi
}
if [[ ${1:-} == web ]]; then safe "${key_root}/web-sponsor.key"; else
  for slot in a b c; do safe "${key_root}/agent-${slot}.key"; safe "${key_root}/agent-${slot}-sepolia.key"; done
  safe "${HOME}/.config/ethglobal/hedera.env"
fi
if [[ ${1:-} == web ]]; then
  ssh hetzner-n8n "install -m 400 -o tk-web -g tk-web /dev/stdin /etc/three-keys/keys/web/hedera.key" < "${key_root}/web-sponsor.key"
  exit 0
fi
for pair in "claude:a" "gpt:b" "gemini:c"; do
  name=${pair%%:*}; slot=${pair##*:}
  ssh hetzner-n8n "install -m 400 -o tk-${name} -g tk-${name} /dev/stdin /etc/three-keys/keys/${name}/hedera.key" < "${key_root}/agent-${slot}.key"
  ssh hetzner-n8n "install -m 400 -o tk-${name} -g tk-${name} /dev/stdin /etc/three-keys/keys/${name}/sepolia.key" < "${key_root}/agent-${slot}-sepolia.key"
done
awk -F= '/^(export )?HEDERA_ACCOUNT_ID=/{sub(/^(export )?HEDERA_ACCOUNT_ID=/,"HEDERA_OPERATOR_ID="); print; next} /^(export )?HEDERA_PRIVATE_KEY=/{sub(/^(export )?HEDERA_PRIVATE_KEY=/,"HEDERA_OPERATOR_KEY="); print}' "${HOME}/.config/ethglobal/hedera.env" | ssh hetzner-n8n 'install -m 600 -o root -g root /dev/stdin /etc/three-keys/proposer.env'
ssh hetzner-n8n "cut -d= -f1 /etc/three-keys/proposer.env"
