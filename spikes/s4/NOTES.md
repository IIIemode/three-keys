# S4 - ENS (Sepolia, ENSv2): parent name + agent subname on its own Permissioned Resolver

Date: 2026-12-03. Status: **PASS** (all criteria met; one structural difference from the earlier pilot, see Gotchas 1).

## Pass criterion vs result

| criterion | result |
|---|---|
| parent name registered, records set | `threekeys.eth`, 60 days (expires 2027-02-01), 6 records |
| `claude.threekeys.eth` with its OWN Permissioned Resolver | yes, separate proxy, registered in the parent's UserRegistry with that resolver pointer |
| agent key writes `last-verdict` | tx succeeded (152k gas), value `spike: yes` |
| agent key `setText(agent-context)` reverts | `cast call` simulation reverts `EACUnauthorizedAccountRoles`; a real tx with explicit gas limit is mined with status 0 (visible on Etherscan) |
| agent key `last-verdict` on the parent resolver reverts | simulation reverts |
| everything resolves via the Universal Resolver | viem `getEnsText` / `getEnsResolver` on `sepolia`, see `read.mjs` (run from `spikes/`: `node s4/read.mjs`) |

## Names and addresses (Sepolia, chain 11155111)

- Parent label: `threekeys` (was available; no fallback needed).
- ETHRegistrar: `0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3`
- ETHRegistry (holds `.eth` labels; `ETH_REGISTRY()` of the registrar): `0xD4eBcbBdF463C9c45784603Db0dDD499BC44A8B4`
- MockUSDC (rent token, public `mint`): `0x240b0316df57887dbbe58b586508b19e633a14aa`
- VerifiableFactory: `0xda70306c98e97ece36f997a21368e53298572991`
- PermissionedResolverImpl: `0x115eb53f0c60696633855f90b138178fb40b2b2c`
- UserRegistryImpl: `0x9BD8a88719068D09ecee662f36C0E3856708366a` (taken from `ProxyDeployed` events of the factory; the GitHub `deployments/` folder lists a different, newer set that this Sepolia deployment does not use)
- Universal Resolver (proxy): `0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe`
- Ours:
  - parent resolver `0x83293809b7408BCA85A439759B09F42986f15e39` (salt `keccak(OwnedResolver, owner, 101)`)
  - `claude` resolver `0xa3b8125042a98dFE5109f289Bde4Ebd9c2447b10` (salt version 102)
  - parent UserRegistry (subregistry of `threekeys.eth`) `0x2a749D358993828a007064CBB9DD6D4CA984c9BF` (salt `keccak(UserRegistry, namehash(threekeys.eth), 1)`)
- Owner (keystore `ethglobal-test`): `0x978aeFc52948a52B16a0858D7aDF8933489c5558`; agent (`ethglobal-agent`): `0xE2e82454E7B3A683e4500DcFad19bE761253158b`.

## Steps (commands in `env.sh`; tx table in `txs.md`)

1. Deploy 2 resolver proxies: `factory.deployProxy(resolverImpl, salt, initialize([(owner, ALL_ROLES)], []))`, `ALL_ROLES = 0x1111...1111`. Different salts -> different resolvers. Predict the address with `cast call --from owner` (returns the proxy address).
2. Deploy the parent's UserRegistry: `factory.deployProxy(userRegistryImpl, salt, initialize([(owner, ALL_ROLES)]))`.
3. `approve(registrar)` on mock USDC (`mint` first if the balance is short), `commit(makeCommitment(label, owner, secret, userRegistry, parentResolver, 5184000, 0))`, wait 60 s, `register(label, owner, secret, userRegistry, parentResolver, 5184000, USDC, 0)`. Price 1.315 USDC for 60 days. Passing the UserRegistry as `subregistry` at registration saves a later `setSubregistry` tx.
4. Create the subname: `userRegistry.register("claude", owner, 0x0 /*no child registry*/, claudeResolver, ALL_ROLES, parentExpiry)` -> a token in the parent's UserRegistry with its own resolver pointer. Expiry must not exceed the parent's (read `ETHRegistry.getExpiry(uint256(keccak(label)))`).
5. Records via `multicall(bytes[])` of `setText(bytes dnsName, string key, string value)`: 6 parent records in one tx, 5 agent records in one tx. Setters take the DNS-encoded name.
6. Grant: `claudeResolver.grantSetterRoles(abi(setText(0x, "last-verdict", "")), agent)` from the owner. The role is `ROLE_SET_TEXT` on resource `keccak("last-verdict")` (`hasRoles` true, `hasRootRoles` false).
7. Agent: `setText(claude.threekeys.eth, "last-verdict", "spike: yes")` succeeds; `setText(.., "agent-context", ..)` reverts.

## Evidence (Sepolia Etherscan)

Revert data of the simulations; all are `0x4b27a133` = `EACUnauthorizedAccountRoles(resource, roles, account)` unless noted:

- agent `agent-context` on the claude resolver: resource `0x159232e9...0c3464` (= `keccak("agent-context")`), roles `0x10` (`ROLE_SET_TEXT`).
- agent `last-verdict` on the PARENT resolver (for the name `threekeys.eth` and for `claude.threekeys.eth`): revert, resource `0x21a40d58...a9d6b9` (= `keccak("last-verdict")`). The agent holds the role only on the claude resolver instance.
- agent `setAddress`: revert (role `0x1`). agent `grantSetterRoles` (to widen its own rights): revert `0xd1a3b355` = `EACCannotGrantRoles`.

Key transactions (full table with gas: `txs.md`):

- register parent: https://sepolia.etherscan.io/tx/0x332ac22f002d8ec45725205124ff53d08f37bb10d8687b885787ec8beb4a25b2
- register `claude`: https://sepolia.etherscan.io/tx/0x3c09e64b0063b6e67b3dbbb8f6327cd6e5727ec9b2f0c2b119bdbc2595e19408
- grant `last-verdict` to the agent: https://sepolia.etherscan.io/tx/0xc4e6043de76815e31cb6ee2140d9e7053cdb126cf6caf56ee16cd24a8c16c049
- agent writes `last-verdict` (success): https://sepolia.etherscan.io/tx/0x32bd2d3c96da98f58df22e30038d5c7fd96cff0db6dbf159d626f10346b6528b
- agent writes `agent-context` (reverted on chain, status 0, gas limit 200000, 33688 used): https://sepolia.etherscan.io/tx/0xb955ec9138f469d28baa0bee58e75a91f08cf9767a6b763f81d6b871f134df69

Read-back (viem through the Universal Resolver): parent resolver = our parent proxy; `committee` = `claude,gpt,gemini`; claude resolver = our own proxy; `vendor` = `anthropic`, `model` = `claude-sonnet-5.5`, `agent-context` = `risk officer (placeholder)` (unchanged after the rejected agent tx), `last-verdict` = `spike: yes`. Also checked with `cast call $UR 'resolve(bytes,bytes)' <dnsName> <text calldata>`.

## Cost

12 transactions listed in `txs.md` (3 deploys, approve, commit, register, subname register, 2 multicalls, grant, agent write, agent revert) plus one 0.01 ETH top-up of the agent key and one `nonce too low` retry = about 6.24M gas. At the Sepolia price of the day (a few milli-gwei) that is far below 0.0001 ETH. About 10 minutes wall clock with 7 s pauses. Rent: 1.315 mock USDC.

Production estimate for 3 agents: parent part once (resolver 0.79M + UserRegistry 0.90M + commit/register 0.92M + approve + parent records 1.0M, about 3.7M) plus per agent: subname register 0.50M + resolver deploy 0.79M + records multicall 0.88M + grant 0.26M, about 2.4M each. Total about 11M gas, about 21 txs.

## Gotchas

1. **A subname on its own resolver needs a subregistry on the parent.** The earlier pilot only wrote wildcard records on the parent's resolver (no registry entry), which cannot give a subname a separate resolver. Here the parent is registered with a `UserRegistry` as `subregistry`, and the subname is an entry in it with its own resolver pointer. The Universal Resolver then resolves `claude.threekeys.eth` to the claude resolver (verified with `getEnsResolver`).
2. The setter role is scoped by record KEY and by resolver INSTANCE, not by name. The agent has `last-verdict` on the claude resolver, so it could write a `last-verdict` record for any name stored on that resolver, including a record for `threekeys.eth` inside the claude resolver (the simulation passes) - but nobody reads it: `threekeys.eth` resolves through the parent resolver, where the agent has no role (reverts). Never grant the agent anything on the parent resolver.
3. `grantRoles` is disabled; use `grantSetterRoles(setterCalldata, account)` (only selector and key matter) and `revokeRoles(resource, roleBitmap, account)`.
4. Public RPC lag: one send hit `nonce too low` right after a deploy even with a 7 s pause. The production script must retry on `nonce too low`, or use a keyed RPC and wait for receipts.
5. `cast send --gas-limit N` skips gas estimation, so a reverting call is mined with status 0 - this is how the on-chain failed tx was produced; without a gas limit cast refuses to send a call that fails estimation.
6. The view `text(bytes32,string)` called directly on the resolver reverts with empty data; read through the Universal Resolver (`resolve(bytes,bytes)`, viem `getEnsText`), as the apps do.
7. Docs say `setAddress(name, ...)`; the deployed contract takes `setAddress(bytes dnsName, uint256 coinType, bytes value)` and `setText(bytes dnsName, string key, string value)`. Trust `cast call` simulation.
8. Resolver salt: one resolver per (owner, version) in the pilot scheme. Versions 101/102 were used here (the pilot used 0); production needs fresh salts (e.g. 201..203) or a different owner.
9. Duration 60 days = 5184000 s (the minimum is 28 days).

## What the production setup script must do

1. Check `isAvailable(label)` (fallbacks `three-keys`, `threekeysdao`); ensure mock USDC balance (`mint`) and `approve`.
2. Deploy the parent resolver, the parent's UserRegistry and one resolver per agent (all different salts); predict addresses with `eth_call` first.
3. commit -> wait >= 60 s -> register the parent with `subregistry = UserRegistry`, `resolver = parentResolver`.
4. For each agent: `userRegistry.register(agentLabel, owner, 0x0, agentResolver, roles, parentExpiry)`; write the agent's owner-only records with one `multicall`.
5. For each agent: `grantSetterRoles(setText(0x,"last-verdict",""), agentKey)` on THAT agent's resolver only.
6. Negative tests (simulate `eth_call` from the agent key, expect selector `0x4b27a133`): own `agent-context`, own `hedera-pubkey`, `last-verdict` on the parent resolver, `last-verdict` on another agent's resolver, `setAddress`, `grantSetterRoles`. Positive: the agent `last-verdict` write succeeds.
7. Keep the parent records that workers read (`committee`, `hedera-treasury`, `hcs-*`, `agent-endpoint[web]`) updatable by the owner via `multicall` once real Hedera ids exist. Retry sends on `nonce too low`, wait for receipts, pause between sends on the public RPC.
8. Renew before expiry (2027-02-01 for this name): `renew` is payable in mock USDC by anyone.
