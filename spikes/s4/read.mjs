// Read the S4 ENS setup back through the Universal Resolver (viem, sepolia). Run from spikes/: node s4/read.mjs
import { createPublicClient, http } from 'viem'
import { sepolia } from 'viem/chains'
import { normalize } from 'viem/ens'

const rpc = process.env.SEPOLIA_RPC ?? 'https://ethereum-sepolia-rpc.publicnode.com'
const c = createPublicClient({ chain: sepolia, transport: http(rpc) })
const PARENT = process.env.PARENT ?? 'threekeys.eth'
const AGENTS = (process.env.AGENTS ?? 'claude').split(',')

const parentKeys = ['committee', 'agent-endpoint[web]', 'hedera-treasury', 'hcs-requests', 'hcs-proposals', 'hcs-verdicts']
const agentKeys = ['vendor', 'model', 'agent-context', 'hedera-pubkey', 'hedera-account', 'last-verdict']

for (const [name, keys] of [[PARENT, parentKeys], ...AGENTS.map((a) => [`${a}.${PARENT}`, agentKeys])]) {
  const n = normalize(name)
  console.log(`== ${n}`)
  console.log('  resolver:', await c.getEnsResolver({ name: n }))
  for (const key of keys) console.log(`  ${key} =`, JSON.stringify(await c.getEnsText({ name: n, key })))
}
