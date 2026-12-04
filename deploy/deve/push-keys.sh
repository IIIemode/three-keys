#!/usr/bin/env bash
set -euo pipefail

key_root="${HOME}/.config/three-keys/keys"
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
