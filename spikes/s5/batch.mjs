import { createPublicClient, http, parseAbi } from 'viem';
import { mainnet } from 'viem/chains';
import { pegCheck } from './peg.mjs';
const url = process.argv[2];
const c = createPublicClient({ chain: mainnet, transport: http(url,{timeout:15000}) });
const USDC='0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', USDT='0xdAC17F958D2ee523a2206206994597C13D831ec7', QUOTER='0x61fFE014bA17989E743c5F6cB21bF9697530B21e';
const P={peg:'0x3416cF6C708Da44DB2624D63ea0AAef7113527C6',eth:'0x88e6A0c2dDD26FEEb64F039a2c41296FcB3f5640',btc:'0x4585FE77225b41b697C938B018E2Ac67Ac5a20c0'};
const pool=parseAbi(['function observe(uint32[]) view returns (int56[],uint160[])','function slot0() view returns (uint160,int24,uint16,uint16,uint16,uint8,bool)']);
const quoter=[{type:'function',name:'quoteExactInputSingle',stateMutability:'nonpayable',inputs:[{name:'params',type:'tuple',components:[{name:'tokenIn',type:'address'},{name:'tokenOut',type:'address'},{name:'amountIn',type:'uint256'},{name:'fee',type:'uint24'},{name:'sqrtPriceLimitX96',type:'uint160'}]}],outputs:[{name:'a',type:'uint256'},{name:'b',type:'uint160'},{name:'c',type:'uint32'},{name:'d',type:'uint256'}]}];
const mean=(a)=>{const d=a[1]-a[0];let m=d/1800n;if(d<0n&&d%1800n!==0n)m-=1n;return Number(m)};
const t=performance.now();
const r=await c.multicall({allowFailure:false,contracts:[
 {address:P.peg,abi:pool,functionName:'observe',args:[[1800,0]]},
 {address:P.eth,abi:pool,functionName:'observe',args:[[1800,0]]},{address:P.eth,abi:pool,functionName:'slot0'},
 {address:P.btc,abi:pool,functionName:'observe',args:[[1800,0]]},{address:P.btc,abi:pool,functionName:'slot0'}]});
const tM=performance.now()-t;
const q=await c.simulateContract({address:QUOTER,abi:quoter,functionName:'quoteExactInputSingle',args:[{tokenIn:USDC,tokenOut:USDT,amountIn:1000_000000n,fee:100,sqrtPriceLimitX96:0n}]});
const total=performance.now()-t;
const pct=(tw,st)=>(Math.pow(1.0001,Number(st)-tw)-1)*100;
const ethTw=mean(r[1][0]),ethSt=r[2][1],btcTw=mean(r[3][0]),btcSt=r[4][1];
console.log(JSON.stringify({url,multicallMs:Math.round(tM),totalWithQuoterMs:Math.round(total),peg:pegCheck({spotOut:q.result[0],spotIn:1000_000000n,twapTick:mean(r[0][0])}),
 ethUsdChangePct:-pct(ethTw,ethSt),ethTw,ethSt,btcEthChangePct:pct(btcTw,btcSt),btcTw,btcSt}));
// quoter via multicall (non-view)
try{const m=await c.multicall({allowFailure:false,contracts:[{address:QUOTER,abi:quoter,functionName:'quoteExactInputSingle',args:[{tokenIn:USDC,tokenOut:USDT,amountIn:1000_000000n,fee:100,sqrtPriceLimitX96:0n}]}]});console.log('quoter via multicall ok',m[0][0])}catch(e){console.log('quoter via multicall fail',e.shortMessage||e.message.slice(0,120))}
