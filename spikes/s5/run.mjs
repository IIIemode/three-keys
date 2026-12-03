import { createPublicClient, http, parseAbi } from 'viem';
import { mainnet } from 'viem/chains';
import { pegCheck, tickToPrice } from './peg.mjs';
const RPCS = ['https://ethereum-rpc.publicnode.com','https://eth.llamarpc.com','https://rpc.ankr.com/eth','https://cloudflare-eth.com','https://eth.drpc.org','https://1rpc.io/eth','https://eth-mainnet.public.blastapi.io','https://rpc.mevblocker.io'];
const url = process.argv[2] || RPCS[0];
const c = createPublicClient({ chain: mainnet, transport: http(url, {timeout: 15000}), batch: { multicall: true } });
const FACT='0x1F98431c8aD98523631AE4a59f267346ea31F984', QUOTER='0x61fFE014bA17989E743c5F6cB21bF9697530B21e';
const USDC='0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', USDT='0xdAC17F958D2ee523a2206206994597C13D831ec7', WETH='0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', WBTC='0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599';
const erc=parseAbi(['function symbol() view returns (string)','function decimals() view returns (uint8)','function balanceOf(address) view returns (uint256)']);
const fac=parseAbi(['function getPool(address,address,uint24) view returns (address)']);
const pool=parseAbi(['function observe(uint32[]) view returns (int56[],uint160[])','function slot0() view returns (uint160,int24,uint16,uint16,uint16,uint8,bool)','function token0() view returns (address)','function token1() view returns (address)','function liquidity() view returns (uint128)']);
const quoter=[{type:'function',name:'quoteExactInputSingle',stateMutability:'nonpayable',inputs:[{name:'params',type:'tuple',components:[{name:'tokenIn',type:'address'},{name:'tokenOut',type:'address'},{name:'amountIn',type:'uint256'},{name:'fee',type:'uint24'},{name:'sqrtPriceLimitX96',type:'uint160'}]}],outputs:[{name:'amountOut',type:'uint256'},{name:'sqrtPriceX96After',type:'uint160'},{name:'initializedTicksCrossed',type:'uint32'},{name:'gasEstimate',type:'uint256'}]}];
const t0=performance.now(); let calls=0;
const rd=(a)=>{calls++;return c.readContract(a)};
const out={rpc:url};
for (const [n,a] of [['USDC',USDC],['USDT',USDT],['WETH',WETH],['WBTC',WBTC]]) out[n]=[await rd({address:a,abi:erc,functionName:'symbol'}),await rd({address:a,abi:erc,functionName:'decimals'})];
// 1 pools USDC/USDT
const cand={};
for (const fee of [100,500]) { const p=await rd({address:FACT,abi:fac,functionName:'getPool',args:[USDC,USDT,fee]}); const [bu,bt]=await Promise.all([rd({address:USDC,abi:erc,functionName:'balanceOf',args:[p]}),rd({address:USDT,abi:erc,functionName:'balanceOf',args:[p]})]); cand[fee]={pool:p,usdc:Number(bu)/1e6,usdt:Number(bt)/1e6}; }
out.usdcusdtPools=cand;
const best=Object.entries(cand).sort((a,b)=>(b[1].usdc+b[1].usdt)-(a[1].usdc+a[1].usdt))[0]; const fee=Number(best[0]), P=best[1].pool; out.chosen={fee,pool:P};
const tk0=await rd({address:P,abi:pool,functionName:'token0'}); const usdcIsToken0=tk0.toLowerCase()===USDC.toLowerCase();
// 2 spot
const q=await c.simulateContract({address:QUOTER,abi:quoter,functionName:'quoteExactInputSingle',args:[{tokenIn:USDC,tokenOut:USDT,amountIn:1000_000000n,fee,sqrtPriceLimitX96:0n}]}); calls++;
const spotOut=q.result[0];
// 3 twap
async function twap(addr){const [tc]=await rd({address:addr,abi:pool,functionName:'observe',args:[[1800,0]]}); const d=tc[1]-tc[0]; let m=d/1800n; if(d<0n&&d%1800n!==0n)m-=1n; return Number(m);}
const twapTick=await twap(P);
const [,spotTickUsdc]=await rd({address:P,abi:pool,functionName:'slot0'});
out.peg=pegCheck({spotOut,spotIn:1000_000000n,twapTick,usdcIsToken0});
out.peg.twapTick=twapTick; out.peg.spotOut=spotOut.toString(); out.peg.usdcIsToken0=usdcIsToken0; out.peg.slot0Tick=Number(spotTickUsdc);
out.synthetic=pegCheck({spotOut:990_000000n,spotIn:1000_000000n,twapTick:0,usdcIsToken0:true});
// 5 stress
async function stress(name,a,b,fees,d0,d1,token0IsA){ // price of A in terms of B ... report percent change of token1/token0
  const res=[]; for(const f of fees){const p=await rd({address:FACT,abi:fac,functionName:'getPool',args:[a,b,f]}); if(/^0x0+$/.test(p))continue; const liq=await rd({address:p,abi:pool,functionName:'liquidity'}); res.push({fee:f,pool:p,liq});}
  res.sort((x,y)=>(y.liq>x.liq?1:-1)); const p=res[0]; const tw=await twap(p.pool); const [,st]=await rd({address:p.pool,abi:pool,functionName:'slot0'});
  const t0=await rd({address:p.pool,abi:pool,functionName:'token0'});
  const pctToken1PerToken0=(Math.pow(1.0001,Number(st)-tw)-1)*100;
  return {name,candidates:res.map(r=>({fee:r.fee,pool:r.pool,liq:r.liq.toString()})),chosen:p.pool,fee:p.fee,token0:t0,twapTick:tw,spotTick:Number(st),pctChange_token1_per_token0:pctToken1PerToken0,
    spotPrice:tickToPrice(Number(st),d0,d1),twapPrice:tickToPrice(tw,d0,d1)};}
out.stress=[await stress('WETH/USDC',USDC,WETH,[500,3000],6,18),await stress('WBTC/WETH',WBTC,WETH,[500,3000],8,18)];
out.latencyMs=Math.round(performance.now()-t0); out.sequentialCalls=calls;
console.log(JSON.stringify(out,(k,v)=>typeof v==='bigint'?v.toString():v,2));
