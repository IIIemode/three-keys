import { Client, AccountId, PrivateKey, Hbar, TransferTransaction, TopicCreateTransaction, TopicMessageSubmitTransaction, TransactionId } from '@hiero-ledger/sdk';
import { parsePrivateKey } from '../s1/lib.mjs';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const MIRROR='https://testnet.mirrornode.hedera.com/api/v1';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const mirror=async p=>{const r=await fetch(MIRROR+p);return {status:r.status,json:r.status===200?await r.json():null}};
const op=Client.forTestnet().setOperator(AccountId.fromString(process.env.HEDERA_ACCOUNT_ID),parsePrivateKey(process.env.HEDERA_PRIVATE_KEY));
const bal=async()=>(await (await fetch(`${MIRROR}/balances?account.id=${process.env.HEDERA_ACCOUNT_ID}`)).json()).balances[0].balance/1e8;
const out={}; const log=(...a)=>console.error('[s3]',...a); setTimeout(()=>{console.error('HARD TIMEOUT',JSON.stringify(out));process.exit(2)},100000);
// 1 key (as a browser would)
const visitorKey=PrivateKey.generateECDSA();
const keyDir=path.join(os.homedir(),'.config/three-keys/keys'); fs.mkdirSync(keyDir,{recursive:true,mode:0o700});
fs.writeFileSync(path.join(keyDir,'visitor-s3.key'),visitorKey.toStringRaw(),{mode:0o600});
const evm=visitorKey.publicKey.toEvmAddress(); out.evmAlias='0x'+evm;
const b0=await bal();
// 2 alias transfer
let t=performance.now();
const tx=await new TransferTransaction().addHbarTransfer(AccountId.fromString(process.env.HEDERA_ACCOUNT_ID),Hbar.fromTinybars(-50_000_000)).addHbarTransfer(AccountId.fromEvmAddress(0,0,evm),Hbar.fromTinybars(50_000_000)).execute(op);
const rec=await tx.getRecord(op);
out.aliasTransfer={txId:tx.transactionId.toString(),ms:Math.round(performance.now()-t),senderFeeHbar:rec.transactionFee.toBigNumber().toString(),autoAccountId:rec.receipt.accountId?.toString()??null,status:rec.receipt.status.toString()};
log('before','// 3 mirror');
// 3 mirror lookup with lag
t=performance.now(); let acc,tries=0;
while(true){tries++;const r=await mirror('/accounts/0x'+evm);if(r.status===200){acc=r.json;break}if(performance.now()-t>60000)throw new Error('lookup timeout');await sleep(500)}
out.lookup={tries,lagMs:Math.round(performance.now()-t),accountId:acc.account,hollowKeyField:acc.key,balanceTinybar:acc.balance.balance};
const vid=AccountId.fromString(acc.account);
log('before','// 4 topic');
// 4 topic without submit key
const tc=await new TopicCreateTransaction().setTopicMemo('three-keys S3 test').execute(op); const topicId=(await tc.getReceipt(op)).topicId; out.topic=topicId.toString();
log('before','// 5 visitor');
// 5 visitor message
const visitor=Client.forTestnet(); // no operator: payer set via transaction id, signed manually
const vtx=await new TopicMessageSubmitTransaction().setTopicId(topicId).setMessage('hello from visitor').setTransactionId(TransactionId.generate(vid)).setMaxTransactionFee(new Hbar(1)).freezeWith(visitor);
await vtx.sign(visitorKey);
t=performance.now();
const vres=await vtx.execute(visitor); const vrcpt=await vres.getReceipt(visitor); const vrec=await vres.getRecord(op); /* receipt query is free and needs no payer; record query is paid by operator, prod reads fees from mirror */
out.visitorMessage={txId:vres.transactionId.toString(),ms:Math.round(performance.now()-t),status:vrcpt.status.toString(),visitorFeeHbar:vrec.transactionFee.toBigNumber().toString(),seq:vrcpt.topicSequenceNumber.toString()};
log('before','// 6 completed');
// 6 completed? poll
t=performance.now(); let acc2;
for(let i=0;i<30;i++){const r=await mirror('/accounts/'+vid.toString());acc2=r.json;if(acc2.key)break;await sleep(500)}
out.after={key:acc2.key,balanceTinybar:acc2.balance.balance,completionPollMs:Math.round(performance.now()-t)};
await sleep(3000);
const m=await mirror(`/topics/${topicId}/messages/${vrcpt.topicSequenceNumber}`);
out.mirrorMessage={payer_account_id:m.json?.payer_account_id,sequence:m.json?.sequence_number};
const tr=await mirror('/transactions/'+vres.transactionId.toString().replace('@','-').replace(/\.(\d+)$/,'-$1'));
const t0=tr.json?.transactions?.find(x=>x.nonce===0);out.mirrorTx=t0&&{charged_tx_fee:t0.charged_tx_fee,result:t0.result,transfers:t0.transfers,children:tr.json.transactions.filter(x=>x.nonce>0).map(x=>x.name)};
out.operatorSpentHbar=b0-await bal();
console.log(JSON.stringify(out,null,2)); op.close(); visitor.close(); process.exit(0);
