export PATH=$HOME/.foundry/bin:$PATH
export ETH_RPC_URL=https://ethereum-sepolia-rpc.publicnode.com
ME=0x978aeFc52948a52B16a0858D7aDF8933489c5558
AGENT=0xE2e82454E7B3A683e4500DcFad19bE761253158b
REG=0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3
USDC=0x240b0316df57887dbbe58b586508b19e633a14aa
FACTORY=0xda70306c98e97ece36f997a21368e53298572991
RESIMPL=0x115eb53f0c60696633855f90b138178fb40b2b2c
UR=0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe
PASS_FILE="$HOME/.config/ethglobal/keystore.pass"
# Checked on every send, as in scripts/setup/ens.sh: a regular file of this user with mode 600.
# `ls -ln` reads the same on macOS and Linux: type and mode bits first, numeric owner third.
pass_safe() { local mode= uid=
  [ -f "$PASS_FILE" ] && read -r mode _ uid _ < <(ls -ln "$PASS_FILE")
  if [ "${mode:0:1}" != "-" ] || [ "${mode:4:6}" != "------" ] || [ "$uid" != "$(id -u)" ]; then
    echo "STOP: $PASS_FILE must be a regular file owned by this user with mode 600" >&2; return 1
  fi; }
sendo() { pass_safe || return 1; cast send --account ethglobal-test --password-file "$PASS_FILE" "$@"; }
senda() { pass_safe || return 1; cast send --account ethglobal-agent --password-file "$PASS_FILE" "$@"; }
dns() { python3 -c "import sys;n=sys.argv[1].split('.');print('0x'+''.join(format(len(p),'02x')+p.encode().hex() for p in n)+'00')" "$1"; }
LABEL=threekeys
PARENT=threekeys.eth
SUBN=claude.threekeys.eth
USERREGIMPL=0x9BD8a88719068D09ecee662f36C0E3856708366a
ALL=0x1111111111111111111111111111111111111111111111111111111111111111
ZERO=0x0000000000000000000000000000000000000000
ZB=0x0000000000000000000000000000000000000000000000000000000000000000
# usage: T <label> <who:o|a> args...  -> logs hash+gas to txs.md, prints status
T() { local lbl=$1 who=$2; shift 2; local out
  if [ $who = o ]; then out=$(sendo --json "$@" 2>&1); else out=$(senda --json "$@" 2>&1); fi
  echo "$out" | python3 -c "
import sys,json,re
t=sys.stdin.read()
try:
  d=json.loads(t); print('| $lbl | $who | ['+d['transactionHash'][:12]+'](https://sepolia.etherscan.io/tx/'+d['transactionHash']+') | '+str(int(d['gasUsed'],16) if isinstance(d['gasUsed'],str) else d['gasUsed'])+' | '+('ok' if d['status'] in ('0x1',1,'1') else 'FAILED')+' |')
except Exception: print('ERR', t[:400])
" | tee -a txs.rows; sleep 7; }
