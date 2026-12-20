import test from 'node:test';
import assert from 'node:assert/strict';
import { minimumPaymentWords, minimumPaymentRefusal } from './default-arca.js';
import { plainRefusal } from './leaves.js';
import { sendOffboard } from './btc-ark.js';
import { readFileSync } from 'node:fs';

test('review refuses below min_leaf with exact decimal precision', () => {
  for (const precision of [0, 2, 8, 18]) {
    for (const min of [1n, 101n, 123456789123456789n]) {
      const info = {server_info:{assets:[{asset:'a',min_leaf:String(min)}]}};
      const words = minimumPaymentRefusal(info,'a',min-1n,{precision,ticker:'A'});
      const amount = words.match(/seconds \(([\d.]+) A\)/)[1];
      assert.equal(BigInt(amount.replace('.','')),min);
      assert.equal(minimumPaymentRefusal(info,'a',min,{precision}),null);
      assert.equal(minimumPaymentRefusal(info,'other',1n),null);
    }
  }
  assert.match(readFileSync('index.html','utf8'), /if\(!devMode\(\)\)\{ const refusal = minimumPaymentRefusal\(leavesApi.info\(\), r.asset, atoms, m0\); if\(refusal\) throw new Error\(refusal\); \}/);
});
test('smallest-leaf refusal precedes generic declined mapping', () => {
  for (const message of [
    "1 is below the operator's smallest leaf in asset abc, 101",


  ]) assert.equal(plainRefusal({code:'declined',message}).message,minimumPaymentWords(101,0,'atoms'));
});
const movement = status => ({id:2,subsystem:{name:'bark.offboard',kind:'send_onchain'},time:{created_at:new Date().toISOString()},intended_balance:-100,effective_balance:0,offchain_fee:0,status,sent_to:[{destination:{type:'bitcoin',value:'addr'},amount:100}]});
const parked = new Error('offboard abc could not complete yet (parked in ReadyForBroadcast); it remains pending and will be retried on wallet sync');
test('parked send follows persisted history to completion without sending twice', async () => {
  let reads=0, sends=0, syncs=0;
  const run = async op => {
    if(op==='history') return ++reads===1 ? [] : [movement(reads<4?'pending':'successful')];
    if(op==='offboard'){sends++;throw parked;}
    if(op==='sync')syncs++;
  };
  assert.deepEqual(await sendOffboard(run,'addr',100n,async()=>{}),{state:'complete'});
  assert.equal(sends,1);assert.equal(syncs,2);
});
test('non-parked error with new pending movement is followed', async () => {
  let reads=0;
  const run=async op=>{
    if(op==='history')return ++reads===1?[]:[movement(reads===2?'pending':'successful')];
    if(op==='offboard')throw Error('network lost');
  };
  assert.equal((await sendOffboard(run,'addr',100n,async()=>{})).state,'complete');
});
test('genuine failure and unrelated existing pending entry still fail', async () => {
  const error=Error('refused');
  await assert.rejects(sendOffboard(async op=>{
    if(op==='history')return [movement('pending')];
    throw error;
  },'addr',100n,async()=>{}),error);
});
test('parked send only fails when history records terminal failure', async () => {
  let reads=0;
  await assert.rejects(sendOffboard(async op=>{
    if(op==='history')return ++reads===1?[]:[movement(reads===2?'pending':'failed')];
    if(op==='offboard')throw parked;
  },'addr',100n,async()=>{}),parked);
});
test('actual default review rejects before balances, quote or Send are reached', async () => {
  const html=readFileSync('index.html','utf8');
  const start=html.indexOf('async function treeSendReview(');
  const source=html.slice(start,html.indexOf('\n}',start)+2);
  const review=new Function('assetMeta','parseAtoms','devMode','leavesApi','minimumPaymentRefusal',
    'return ('+source+')')(
      ()=>({precision:8,ticker:'A'}),()=>100n,()=>false,
      {info:()=>({server_info:{assets:[{asset:'a',min_leaf:'101'}]}})},
      minimumPaymentRefusal);
  await assert.rejects(review({asset:'a',amtS:'0.00000100'}), {
    message:"That's less than the least that can be sent in seconds (0.00000101 A). Nothing was sent."
  });
});
test('parked payment survives unavailable history and sync, then completes', async () => {
  let reads=0, pauses=0;
  const run=async op=>{
    if(op==='history') {
      reads++;
      if(reads===1)return [];
      if(reads===2)throw Error('offline');
      return [movement('successful')];
    }
    if(op==='offboard')throw parked;
    if(op==='sync')throw Error('offline');
  };
  await sendOffboard(run,'addr',100n,async()=>{pauses++;});
  assert.equal(pauses,12);
});
test('a new pending payment to another address does not hide genuine failure', async () => {
  let reads=0;
  const error=Error('refused');
  await assert.rejects(sendOffboard(async op=>{
    if(op==='history')return ++reads===1?[]:[movement('pending')];
    throw error;
  },'other',100n,async()=>{}),error);
});
test('library refusal uses asset metadata for the same minimum shown in review', () => {
  const message="1 is below the operator's smallest leaf in asset abc, 101";
  assert.equal(plainRefusal({code:'declined',message},()=>({precision:8,ticker:'A'})).message,
    minimumPaymentWords(101,8,'A'));
});

test('malformed minimum and change refusal remain safe', () => {
  for(const min_leaf of ['x', '1.2', undefined])
    assert.equal(minimumPaymentRefusal({server_info:{assets:[{asset:'a',min_leaf}]}},'a',1n),null);
  const message = "the change would be below the operator's smallest leaf in asset abc (101 atoms): pay less";
  assert.equal(plainRefusal({code:'declined',message}).message,message);
});
test('initial history failure cannot block an ordinary send', async () => {
  assert.equal(await sendOffboard(async op => { if(op==='history')throw Error('offline'); return 'txid'; },'addr',100n),'txid');
});
for(const mode of ['close','switch','missing','pending','bad amount','empty']) test('bounded follow: '+mode, async () => {
  let clock=1000, reads=0, active=true, syncs=0;
  const result=await sendOffboard(async op => {
    if(op==='offboard')throw parked;
    if(op==='sync')syncs++;
    if(op==='history'){
      if(++reads===1)throw Error('offline');
      if(mode==='missing')return [];
      const m=movement('pending'); m.time.created_at=new Date(1000).toISOString();
      if(mode==='empty')m.sent_to=[];
      if(mode==='bad amount')m.sent_to[0].amount='1.2';
      return [m];
    }
  },'addr',100n,async ms=>{clock+=ms;if(['close','switch'].includes(mode))active=false;},
  {now:()=>clock,parkedWaitMs:4000,active:()=>active});
  assert.equal(result.state,'pending');
  if(['close','switch'].includes(mode))assert.equal(syncs,0);
});

for(const amount of [undefined, null, 'bad', 1.5]) test('malformed history amount preserves original error: '+amount, async()=>{
  let reads=0; const error=Error('refused');
  await assert.rejects(sendOffboard(async op=>{
    if(op==='history'){ const m=movement('pending');m.sent_to[0].amount=amount;return ++reads===1?[]:[m]; }
    throw error;
  },'addr',100n,async()=>{}),error);
});
test('plain string destination also completes', async()=>{
  let reads=0;
  const result=await sendOffboard(async op=>{
    if(op==='history'){const m=movement('successful');m.sent_to[0].destination='addr';return ++reads===1?[]:[m];}
    throw parked;
  },'addr',100n);
  assert.equal(result.state,'complete');
});
test('closing during an unresponsive sync releases the follower', async()=>{
  let reads=0, active=true;
  const result=await sendOffboard(async op=>{
    if(op==='history')return ++reads===1?[]:[movement('pending')];
    if(op==='offboard')throw parked;
    active=false;return new Promise(()=>{});
  },'addr',100n,async()=>{}, {active:()=>active});
  assert.equal(result.state,'pending');
});
