# S4 transactions (Sepolia)

| step | signer (o=owner, a=agent) | tx | gas used | status |
|---|---|---|---|---|
| deploy parent resolver (salt v101) | o | [0x6b7a51089d](https://sepolia.etherscan.io/tx/0x6b7a51089d7a25df9a532bef3c9813a11ddffbcbfab7447b3293751ae35d43e6) | 791358 | ok |
| deploy parent UserRegistry (subregistry) | o | [0xc80e869195](https://sepolia.etherscan.io/tx/0xc80e869195fdfbe2db566bb6b25e00b8db8590b78321162863e6899888e740f6) | 903322 | ok |
| approve USDC | o | [0x84da6d1766](https://sepolia.etherscan.io/tx/0x84da6d17665f4cd81b6f30ecff7d92c975a437f5086ae8de9e08eafe5e8ec2ad) | 30354 | ok |
| deploy claude resolver (salt v102) | o | [0x42e35361fe](https://sepolia.etherscan.io/tx/0x42e35361fe6f380f94f026ede0b3ddf9aff9d4773dae2eb3a515df271fc8af6f) | 791370 | ok |
| commit | o | [0x5d788731db](https://sepolia.etherscan.io/tx/0x5d788731db8936c167b9f66d9366701ae98a2c8b3390dd36a44f60c6e33856ac) | 127458 | ok |
| register threekeys.eth (60d, subregistry=UserRegistry) | o | [0x332ac22f00](https://sepolia.etherscan.io/tx/0x332ac22f002d8ec45725205124ff53d08f37bb10d8687b885787ec8beb4a25b2) | 788967 | ok |
| register claude.threekeys.eth in parent UserRegistry (own resolver) | o | [0x3c09e64b00](https://sepolia.etherscan.io/tx/0x3c09e64b0063b6e67b3dbbb8f6327cd6e5727ec9b2f0c2b119bdbc2595e19408) | 495465 | ok |
| parent records x6 via multicall | o | [0xaf3c876523](https://sepolia.etherscan.io/tx/0xaf3c876523bd476fdfe6636fd88e49082a066e3986e903cb16adf75926412053) | 996681 | ok |
| claude records x5 via multicall | o | [0x1bce899ff0](https://sepolia.etherscan.io/tx/0x1bce899ff0ecff8a05463dbb16f509bf9be8051d6ee582e025fa8e12909f1597) | 875494 | ok |
| grantSetterRoles(setText last-verdict, agent) on claude resolver | o | [0xc4e6043de7](https://sepolia.etherscan.io/tx/0xc4e6043de76815e31cb6ee2140d9e7053cdb126cf6caf56ee16cd24a8c16c049) | 258122 | ok |
| agent setText last-verdict = spike: yes (claude) | a | [0x32bd2d3c96](https://sepolia.etherscan.io/tx/0x32bd2d3c96da98f58df22e30038d5c7fd96cff0db6dbf159d626f10346b6528b) | 152029 | ok |
| agent setText agent-context on claude (EXPECTED REVERT, gas limit 200000) | a | [0xb955ec9138](https://sepolia.etherscan.io/tx/0xb955ec9138f469d28baa0bee58e75a91f08cf9767a6b763f81d6b871f134df69) | 33688 | FAILED (reverted, as intended) |
