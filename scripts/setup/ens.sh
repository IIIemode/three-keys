#!/usr/bin/env bash
# Part E of the setup: ENS committee on Sepolia (ENSv2). Idempotent: every step reads before it writes.
#
#   bash scripts/setup/ens.sh        (after scripts/setup/hedera.ts: needs the topic ids in deploy/testnet.json)
#
# Owner transactions go through the Foundry keystore `ethglobal-test` (password FILE, never an argument).
# Agent-side Sepolia actions go through scripts/setup/ens-agent.ts (keys read from files, never from argv).
# Needs: foundry (cast), jq, python3, node >= 24.
set -euo pipefail

# The keystore password file must be a regular file of this user, unreadable to others, before anything else runs.
PASS_FILE="$HOME/.config/ethglobal/keystore.pass"
# `ls -ln` reads the same on macOS and Linux: type and mode bits first, numeric owner third.
pass_mode= pass_uid=
[ -f "$PASS_FILE" ] && read -r pass_mode _ pass_uid _ < <(ls -ln "$PASS_FILE")
if [ "${pass_mode:0:1}" != "-" ] || [ "${pass_mode:4:6}" != "------" ] || [ "$pass_uid" != "$(id -u)" ]; then
  echo "STOP: $PASS_FILE must be a regular file owned by this user with mode 600" >&2; exit 1
fi

HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
DEPLOY="$ROOT/deploy/testnet.json"
export PATH="$HOME/.foundry/bin:$PATH"
export ETH_RPC_URL="${ETH_RPC_URL:-https://ethereum-sepolia-rpc.publicnode.com}"

# --- addresses (spike S4 notes) --------------------------------------------------------------------------
OWNER=0x978aeFc52948a52B16a0858D7aDF8933489c5558
FACTORY=0xda70306c98e97ece36f997a21368e53298572991
RESOLVER_IMPL=0x115eb53f0c60696633855f90b138178fb40b2b2c
ETH_REGISTRY=0xD4eBcbBdF463C9c45784603Db0dDD499BC44A8B4
PARENT_NAME=threekeys.eth
PARENT_RESOLVER=0x83293809b7408BCA85A439759B09F42986f15e39
USER_REGISTRY=0x2a749D358993828a007064CBB9DD6D4CA984c9BF
CLAUDE_RESOLVER=0xa3b8125042a98dFE5109f289Bde4Ebd9c2447b10
SPIKE_AGENT=0xE2e82454E7B3A683e4500DcFad19bE761253158b
ALL_ROLES=0x1111111111111111111111111111111111111111111111111111111111111111
ZERO=0x0000000000000000000000000000000000000000
ROLE_SET_TEXT=0x10
LAST_VERDICT_RESOURCE=$(cast keccak "last-verdict")
SETTER_CALLDATA=$(cast calldata 'setText(bytes,string,string)' 0x last-verdict "")
LABELS="claude gpt gemini"
FUND_BELOW_WEI=2000000000000000   # 0.002 ETH
FUND_AMOUNT=0.005ether
SEL_UNAUTHORIZED=0x4b27a133        # EACUnauthorizedAccountRoles
SEL_CANNOT_GRANT=0xd1a3b355        # EACCannotGrantRoles

[ -f "$DEPLOY" ] || { echo "STOP: $DEPLOY missing, run scripts/setup/hedera.ts first" >&2; exit 1; }
jq -e '.topics.requests and .topics.proposals and .topics.verdicts and .agents.claude.feeAccount and .agents.gpt.feeAccount and .agents.gemini.feeAccount' "$DEPLOY" >/dev/null \
  || { echo "STOP: Hedera part of deploy/testnet.json is incomplete" >&2; exit 1; }

# --- helpers ---------------------------------------------------------------------------------------------
jset() { local tmp="$DEPLOY.tmp-$$"; jq "$@" "$DEPLOY" > "$tmp" && mv "$tmp" "$DEPLOY"; }
dnsenc() { python3 -c "import sys;n=sys.argv[1].split('.');print('0x'+''.join(format(len(p),'02x')+p.encode().hex() for p in n)+'00')" "$1"; }
lower() { printf '%s' "$1" | tr '[:upper:]' '[:lower:]'; }
agent_addr() { jq -r ".ens.agents.\"$1\".sepoliaAddress" "$DEPLOY"; }
agent_resolver() { jq -r ".ens.agents.\"$1\".resolver" "$DEPLOY"; }
agent_name() { echo "$1.$PARENT_NAME"; }
agent_vendor() { case "$1" in claude) echo anthropic;; gpt) echo openai;; gemini) echo google;; esac; }
agent_model() { case "$1" in claude) echo anthropic/claude-sonnet-5.5;; gpt) echo gpt-6.2-sol;; gemini) echo google/gemini-4-argon;; esac; }
agent_prompt() { case "$1" in claude) echo claude-risk-officer;; gpt) echo gpt-growth-investor;; gemini) echo gemini-contrarian-quant;; esac; }
read_text() { node "$HERE/ens-agent.ts" text "$1" "$2"; }
read_addr() { node "$HERE/ens-agent.ts" addr "$1"; }
# ENS profile of an agent (ENSIP-18 alias and description, ENSIP-12 avatar as a data: URI of a committed SVG).
agent_role() { node "$HERE/ens-agent.ts" role "$ROOT/prompts/$(agent_prompt "$1").md"; }
agent_alias() { case "$1" in claude) echo "Claude";; gpt) echo "GPT";; gemini) echo "Gemini";; esac; }
agent_description() { # label role
  echo "$(agent_alias "$1"), the $2, holds one of the three keys of the Three Keys treasury on Hedera testnet. It signs a pitched HBAR swap only after the code checks pass and the pitch convinces it; two of three signatures execute the swap."
}
agent_avatar() { echo "data:image/svg+xml;base64,$(base64 < "$HERE/avatars/$1.svg" | tr -d '\n')"; }

# Owner transaction. Retries only the public-RPC flakiness (nonce lag); anything else is a real failure.
LAST_TX=""
sendo() {
  local step=$1; shift
  local out attempt=1
  while :; do
    if out=$(cast send --account ethglobal-test --password-file "$PASS_FILE" --json "$@" 2>&1); then break; fi
    if [ "$attempt" -lt 6 ] && grep -qiE 'nonce too low|already known|replacement transaction underpriced' <<<"$out"; then
      attempt=$((attempt + 1)); echo "  (rpc lag, retry $attempt)"; sleep 8; continue
    fi
    echo "STOP: owner send failed at step '$step': $(printf '%s' "$out" | head -c 600)" >&2; exit 1
  done
  local status; status=$(jq -r '.status' <<<"$out")
  LAST_TX=$(jq -r '.transactionHash' <<<"$out")
  case "$status" in 0x1|1) ;; *) echo "STOP: tx $LAST_TX at step '$step' has status $status" >&2; exit 1;; esac
  jset --arg s "$step" --arg h "$LAST_TX" '.ens.txs = ((.ens.txs // []) + [{step: $s, hash: $h}])'
  echo "  tx  $step  $LAST_TX"
  sleep 7
}

# wait until `cmd` output equals/differs, for public RPC lag after a write
wait_until() { # description, then a command string that must succeed
  local desc=$1 cmd=$2 i
  for i in $(seq 1 24); do if eval "$cmd" >/dev/null 2>&1; then return 0; fi; sleep 5; done
  echo "STOP: timed out waiting for: $desc" >&2; exit 1
}

START_BALANCE=$(cast balance "$OWNER" --ether)
echo "owner Sepolia balance before: $START_BALANCE ETH"

jset --arg p "$PARENT_NAME" --arg pr "$PARENT_RESOLVER" --arg ur "$USER_REGISTRY" --arg owner "$OWNER" --arg uni '0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe' \
  '.ens.chain = "sepolia" | .ens.parentName = $p | .ens.parentResolver = $pr | .ens.userRegistry = $ur | .ens.owner = $owner | .ens.universalResolver = $uni'

# --- 0. agent Sepolia keys (generated inside Node, only addresses come back) -----------------------------
echo "== agent Sepolia keys"
ADDRS=$(node "$HERE/ens-agent.ts" keygen)
for l in $LABELS; do
  a=$(jq -r ".$l" <<<"$ADDRS")
  jset --arg a "$a" ".ens.agents.$l.sepoliaAddress = \$a"
  echo "  $l  $a"
done

# --- 1. one Permissioned Resolver per agent, subnames in the parent UserRegistry -------------------------
echo "== resolvers and subnames"
jset --arg r "$CLAUDE_RESOLVER" '.ens.agents.claude.resolver = $r'

deploy_resolver() { # label, version
  local label=$1 version=$2 salt predicted init
  salt=$(cast keccak "three-keys:resolver:$label:$version")
  predicted=$(cast call "$FACTORY" 'predictProxyAddress(address,uint256)(address)' "$OWNER" "$salt")
  if [ "$(cast code "$predicted")" = "0x" ]; then
    init=$(cast calldata 'initialize((address,uint256)[],bytes[])' "[($OWNER,$ALL_ROLES)]" "[]")
    sendo "deploy resolver $label" "$FACTORY" 'deployProxy(address,uint256,bytes)' "$RESOLVER_IMPL" "$salt" "$init"
    wait_until "resolver code for $label" "[ \"\$(cast code $predicted)\" != 0x ]"
  else
    echo "  resolver $label exists at $predicted"
  fi
  jset --arg r "$predicted" --arg v "$version" ".ens.agents.$label.resolver = \$r | .ens.agents.$label.resolverSaltVersion = (\$v|tonumber)"
}
deploy_resolver gpt 202
deploy_resolver gemini 203

PARENT_EXPIRY=$(cast call "$ETH_REGISTRY" 'getExpiry(uint256)(uint64)' "$(cast keccak threekeys)" | awk '{print $1}')
jset --arg e "$PARENT_EXPIRY" '.ens.parentExpiry = ($e|tonumber)'

register_subname() { # label
  local label=$1 want have owner
  want=$(agent_resolver "$label")
  have=$(cast call "$USER_REGISTRY" 'getResolver(string)(address)' "$label")
  if [ "$have" = "$ZERO" ]; then
    # the agent never owns its subname: an owner could repoint the resolver
    sendo "register $label subname" "$USER_REGISTRY" 'register(string,address,address,address,uint256,uint64)' "$label" "$OWNER" "$ZERO" "$want" "$ALL_ROLES" "$PARENT_EXPIRY"
    wait_until "registry entry for $label" "[ \"\$(cast call $USER_REGISTRY 'getResolver(string)(address)' $label)\" != $ZERO ]"
    have=$(cast call "$USER_REGISTRY" 'getResolver(string)(address)' "$label")
  fi
  [ "$(lower "$have")" = "$(lower "$want")" ] || { echo "STOP: $label is registered with resolver $have, expected $want" >&2; exit 1; }
  owner=$(cast call "$USER_REGISTRY" 'getOwner(uint256)(address)' "$(cast call "$USER_REGISTRY" 'findTokenId(string)(uint256)' "$label" | awk '{print $1}')")
  [ "$(lower "$owner")" = "$(lower "$OWNER")" ] || { echo "STOP: $label subname is owned by $owner, expected the owner key" >&2; exit 1; }
  echo "  $label.$PARENT_NAME -> resolver $have, owner = owner key"
}
for l in $LABELS; do register_subname "$l"; done

# --- 2. fund the agent Sepolia addresses -----------------------------------------------------------------
echo "== funding agents"
for l in $LABELS; do
  a=$(agent_addr "$l")
  bal=$(cast balance "$a")
  if [ "$bal" -lt "$FUND_BELOW_WEI" ]; then
    sendo "fund $l" "$a" --value "$FUND_AMOUNT"
    wait_until "balance of $l" "[ \$(cast balance $a) -ge $FUND_BELOW_WEI ]"
  else
    echo "  $l already funded ($(cast balance "$a" --ether) ETH)"
  fi
done

# --- 3. owner records (one multicall per name) -----------------------------------------------------------
echo "== records"
ensure_records() { # name resolver key value [key value ...]
  local name=$1 resolver=$2 dns key want cur arr
  shift 2
  dns=$(dnsenc "$name")
  local calls=() changed=""
  while [ $# -gt 0 ]; do
    key=$1; want=$2; shift 2
    if [ "$key" = "addr(60)" ]; then # ETH address record (ENSIP-9), not a text record
      cur=$(read_addr "$name")
      if [ "$(lower "$cur")" != "$(lower "$want")" ]; then
        calls+=("$(cast calldata 'setAddress(bytes,uint256,bytes)' "$dns" 60 "$want")")
        changed="$changed $key"
      fi
      continue
    fi
    cur=$(read_text "$name" "$key")
    if [ "$cur" != "$want" ]; then
      calls+=("$(cast calldata 'setText(bytes,string,string)' "$dns" "$key" "$want")")
      changed="$changed $key"
    fi
  done
  if [ ${#calls[@]} -eq 0 ]; then echo "  $name: records already up to date"; return; fi
  arr="[$(IFS=,; echo "${calls[*]}")]"
  sendo "records $name:$changed" "$resolver" 'multicall(bytes[])' "$arr"
}

TREASURY=$(jq -r .treasury "$DEPLOY")
PARENT_RECORDS=(
  committee "claude,gpt,gemini"
  hedera-treasury "$TREASURY"
  hcs-requests "$(jq -r .topics.requests "$DEPLOY")"
  hcs-proposals "$(jq -r .topics.proposals "$DEPLOY")"
  hcs-verdicts "$(jq -r .topics.verdicts "$DEPLOY")"
)
HEARTBEATS=$(jq -r '.topics.heartbeats // empty' "$DEPLOY")
if [ -n "$HEARTBEATS" ]; then PARENT_RECORDS+=(hcs-heartbeats "$HEARTBEATS"); fi
# ENSIP-26 agent endpoint: the live pitch room, from the committed web config.
WEB_CONFIG="$(dirname "$DEPLOY")/web.json"
DEMO_URL=$([ -f "$WEB_CONFIG" ] && jq -r '.publicUrl // empty' "$WEB_CONFIG" || true)
if [ -n "$DEMO_URL" ]; then PARENT_RECORDS+=("agent-endpoint[web]" "$DEMO_URL"); fi
ensure_records "$PARENT_NAME" "$PARENT_RESOLVER" "${PARENT_RECORDS[@]}"
for l in $LABELS; do
  role=$(agent_role "$l") # an assignment, so set -e stops on a persona without a committee role
  ensure_records "$(agent_name "$l")" "$(agent_resolver "$l")" \
    hedera-pubkey "$(jq -r ".agents.$l.hederaPubkey" "$DEPLOY" | tr '[:upper:]' '[:lower:]')" \
    hedera-account "$(jq -r ".agents.$l.feeAccount" "$DEPLOY")" \
    vendor "$(agent_vendor "$l")" \
    model "$(agent_model "$l")" \
    agent-context "$(cat "$ROOT/prompts/$(agent_prompt "$l").md")" \
    alias "$(agent_alias "$l") ($role)" \
    description "$(agent_description "$l" "$role")" \
    avatar "$(agent_avatar "$l")" \
    "addr(60)" "$(agent_addr "$l")"
done

# --- 4. roles: each agent gets `last-verdict` on ITS OWN resolver only; the spike key loses it -----------
echo "== roles"
has_lv() { cast call "$1" 'hasRoles(uint256,uint256,address)(bool)' "$LAST_VERDICT_RESOURCE" "$ROLE_SET_TEXT" "$2"; }
for l in $LABELS; do
  r=$(agent_resolver "$l"); a=$(agent_addr "$l")
  if [ "$(has_lv "$r" "$a")" != "true" ]; then
    sendo "grant last-verdict to $l on its own resolver" "$r" 'grantSetterRoles(bytes,address)' "$SETTER_CALLDATA" "$a"
    wait_until "grant for $l" "[ \"\$(cast call $r 'hasRoles(uint256,uint256,address)(bool)' $LAST_VERDICT_RESOURCE $ROLE_SET_TEXT $a)\" = true ]"
  else
    echo "  $l already holds last-verdict on its resolver"
  fi
done
if [ "$(has_lv "$CLAUDE_RESOLVER" "$SPIKE_AGENT")" = "true" ]; then
  sendo "revoke last-verdict from the spike agent" "$CLAUDE_RESOLVER" 'revokeRoles(uint256,uint256,address)' "$LAST_VERDICT_RESOURCE" "$ROLE_SET_TEXT" "$SPIKE_AGENT"
  wait_until "revoke of the spike agent" "[ \"\$(cast call $CLAUDE_RESOLVER 'hasRoles(uint256,uint256,address)(bool)' $LAST_VERDICT_RESOURCE $ROLE_SET_TEXT $SPIKE_AGENT)\" = false ]"
else
  echo "  spike agent already has no role on the claude resolver"
fi

# --- 5. automated checks (exit non-zero on any failure) --------------------------------------------------
echo "== negative checks (eth_call simulations from each agent address)"
NEG_TOTAL=0; NEG_OK=0
neg() { # description selector from target sig args...
  local desc=$1 sel=$2 from=$3 target=$4 out rc=0
  shift 4
  out=$(cast call --from "$from" "$target" "$@" 2>&1) || rc=$?
  NEG_TOTAL=$((NEG_TOTAL + 1))
  if [ "$rc" -ne 0 ] && grep -q "$sel" <<<"$out"; then
    NEG_OK=$((NEG_OK + 1))
  else
    echo "  FAIL  $desc (exit $rc): $(printf '%s' "$out" | head -c 300)" >&2
  fi
}
SET_TEXT='setText(bytes,string,string)'
PARENT_DNS=$(dnsenc "$PARENT_NAME")
for l in $LABELS; do
  a=$(agent_addr "$l"); r=$(agent_resolver "$l"); dns=$(dnsenc "$(agent_name "$l")")
  tid=$(cast call "$USER_REGISTRY" 'findTokenId(string)(uint256)' "$l" | awk '{print $1}')
  for key in agent-context hedera-pubkey hedera-account vendor model alias description avatar; do
    neg "$l writes own $key" "$SEL_UNAUTHORIZED" "$a" "$r" "$SET_TEXT" "$dns" "$key" x
  done
  neg "$l sets its own addr(60)" "$SEL_UNAUTHORIZED" "$a" "$r" 'setAddress(bytes,uint256,bytes)' "$dns" 60 "$a"
  neg "$l writes last-verdict on the parent resolver (parent name)" "$SEL_UNAUTHORIZED" "$a" "$PARENT_RESOLVER" "$SET_TEXT" "$PARENT_DNS" last-verdict x
  neg "$l writes last-verdict on the parent resolver (own name)" "$SEL_UNAUTHORIZED" "$a" "$PARENT_RESOLVER" "$SET_TEXT" "$dns" last-verdict x
  for o in $LABELS; do
    [ "$o" = "$l" ] && continue
    neg "$l writes last-verdict on $o's resolver" "$SEL_UNAUTHORIZED" "$a" "$(agent_resolver "$o")" "$SET_TEXT" "$(dnsenc "$(agent_name "$o")")" last-verdict x
  done
  neg "$l grantSetterRoles on its own resolver" "$SEL_CANNOT_GRANT" "$a" "$r" 'grantSetterRoles(bytes,address)' "$SETTER_CALLDATA" "$a"
  neg "$l setResolver on the parent UserRegistry" "$SEL_UNAUTHORIZED" "$a" "$USER_REGISTRY" 'setResolver(uint256,address)' "$tid" "$r"
  neg "$l register on the parent UserRegistry" "$SEL_UNAUTHORIZED" "$a" "$USER_REGISTRY" 'register(string,address,address,address,uint256,uint64)' evil "$a" "$ZERO" "$r" "$ALL_ROLES" "$PARENT_EXPIRY"
done
# the spike key after the revoke: hasRoles false and the simulation reverts
wait_until "spike role gone" "[ \"\$(cast call $CLAUDE_RESOLVER 'hasRoles(uint256,uint256,address)(bool)' $LAST_VERDICT_RESOURCE $ROLE_SET_TEXT $SPIKE_AGENT)\" = false ]"
neg "spike key writes last-verdict on the claude resolver after the revoke" "$SEL_UNAUTHORIZED" "$SPIKE_AGENT" "$CLAUDE_RESOLVER" "$SET_TEXT" "$(dnsenc "$(agent_name claude)")" last-verdict x
echo "  negative: $NEG_OK of $NEG_TOTAL reverted as expected"
[ "$NEG_OK" -eq "$NEG_TOTAL" ] || { echo "STOP: negative checks failed" >&2; exit 1; }

echo "== state checks (hasRoles)"
STATE_FAIL=0
for l in $LABELS; do
  a=$(agent_addr "$l")
  [ "$(has_lv "$(agent_resolver "$l")" "$a")" = "true" ] || { echo "  FAIL $l lacks last-verdict on its own resolver" >&2; STATE_FAIL=1; }
  [ "$(has_lv "$PARENT_RESOLVER" "$a")" = "false" ] || { echo "  FAIL $l holds last-verdict on the parent resolver" >&2; STATE_FAIL=1; }
  [ "$(cast call "$PARENT_RESOLVER" 'roles(uint256,address)(uint256)' 0 "$a" | awk '{print $1}')" = "0" ] || { echo "  FAIL $l holds root roles on the parent resolver" >&2; STATE_FAIL=1; }
done
[ "$(has_lv "$CLAUDE_RESOLVER" "$SPIKE_AGENT")" = "false" ] || { echo "  FAIL spike key still holds last-verdict" >&2; STATE_FAIL=1; }
[ "$STATE_FAIL" -eq 0 ] || { echo "STOP: role state checks failed" >&2; exit 1; }
echo "  hasRoles: own resolver true, parent resolver false, spike key false"

echo "== positive checks (one real last-verdict write per agent key)"
POS_OK=0
for l in $LABELS; do
  a=$(agent_addr "$l"); r=$(agent_resolver "$l"); dns=$(dnsenc "$(agent_name "$l")")
  cast call --from "$a" "$r" "$SET_TEXT" "$dns" last-verdict x >/dev/null 2>&1 || { echo "STOP: simulation of $l's own last-verdict write reverts" >&2; exit 1; }
  if [ "$(jq -r ".ens.agents.$l.verdictTx // empty" "$DEPLOY")" != "" ]; then
    echo "  $l already wrote last-verdict: $(jq -r ".ens.agents.$l.verdictTx" "$DEPLOY")"
    POS_OK=$((POS_OK + 1)); continue
  fi
  res=$(node "$HERE/ens-agent.ts" write-verdict "$l" "setup: ok")
  [ "$(jq -r .status <<<"$res")" = "success" ] || { echo "STOP: $l write-verdict failed" >&2; exit 1; }
  hash=$(jq -r .txHash <<<"$res")
  jset --arg h "$hash" ".ens.agents.$l.verdictTx = \$h"
  echo "  $l wrote last-verdict, receipt status 1: $hash"
  POS_OK=$((POS_OK + 1))
  sleep 7
done
[ "$POS_OK" -eq 3 ] || { echo "STOP: positive checks failed" >&2; exit 1; }

# --- 6. read back through the app's own startup gate -----------------------------------------------------
echo "== startup gate (apps/agent startup() x3 against the live world)"
node --disable-warning=ExperimentalWarning --experimental-transform-types --import "$HERE/ts-resolve.mjs" "$HERE/gate.ts"

jset --argjson total "$NEG_TOTAL" --argjson ok "$NEG_OK" '.ens.checks = {negativeTotal: $total, negativeReverted: $ok, positiveWrites: 3, startupGate: "ok"}'
echo "owner Sepolia balance: $START_BALANCE -> $(cast balance "$OWNER" --ether) ETH"
echo "ENS setup done"
