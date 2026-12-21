import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { putPending, dropPending, loadPending, pendingSends, setPendingTimeout, takePending } from './pending-sends.js'
const html = readFileSync('index.html','utf8'), leaf = readFileSync('leaves.js','utf8')
const store = () => { const m=new Map(); return {getItem:k=>m.get(k),setItem:(k,v)=>m.set(k,v),removeItem:k=>m.delete(k)} }
const tick = async()=>{for(let i=0;i<25;i++) await Promise.resolve()}
test('late put and failed delete cannot revive a tombstoned payment; queue recovers', async()=>{
 const s=store(), rows=new Map(), jobs=[]; let failDelete=true
 globalThis.indexedDB={open(){const r={}; queueMicrotask(()=>{r.result={close(){},transaction(n,m,o){assert.equal(o.durability,'strict'); const tx={abort(){},objectStore(){return {put(v){jobs.push(()=>{rows.set(v.key,v);tx.oncomplete()});return {}},delete(k){queueMicrotask(()=>{if(failDelete)tx.onerror();else {rows.delete(k);tx.oncomplete()}});return {}},getAll(){const q={};queueMicrotask(()=>{q.result=[...rows.values()];q.onsuccess();tx.oncomplete()});return q}}}};return tx}};r.onsuccess()});return r}}
 try {
 const p=putPending(s,'t',{id:'a',state:'waiting'});await tick()
 const d=dropPending(s,'t','a');const rejected=assert.rejects(d)
 jobs.shift()();await p;await rejected
 assert.deepEqual(pendingSends(s,'t'),[])
 assert.deepEqual(await loadPending(s,'t'),[])
 failDelete=false; await dropPending(s,'t','a'); assert.equal(rows.size,0)
 }finally{delete globalThis.indexedDB}
})
test('open failures and timeouts fall back; transaction timeout rejects and queue recovers', async()=>{
 setPendingTimeout(5);const s=store()
 try{
 for(const open of [()=>{throw Error('SecurityError')},()=>({})]){
 globalThis.indexedDB={open};await putPending(s,'t',{id:'fallback'});assert.equal(pendingSends(s,'t').length,1)
 }
 globalThis.indexedDB={open(){const r={};queueMicrotask(()=>{r.result={close(){},transaction(){return {abort(){},objectStore(){return {put(){return {}}}}}}};r.onsuccess()});return r}}
 await assert.rejects(putPending(s,'t',{id:'timeout'}),/timed out/)
 delete globalThis.indexedDB;await putPending(s,'t',{id:'recovered'});assert.equal(pendingSends(s,'t').length,2)
 const broken={getItem:()=>null,setItem(){throw Error('quota')}};assert.throws(()=>putPending(broken,'t',{id:'x'}),/quota/)
 }finally{delete globalThis.indexedDB;setPendingTimeout(5000)}
})
test('both send handlers reenable their buttons when persistence rejects', async()=>{
 const snippets=[...html.matchAll(/    rec.wallet = walletTag\(\);[\s\S]*?Could not save payment:[^\n]+/g)]
 assert.equal(snippets.length,2)
 for(const [code] of snippets){const ok={disabled:true},st={};await new Function('rec','walletTag','_livePendingIds','putPending','localStorage','ok','st','return (async()=>{'+code+'})()')({id:'a'},()=> 't',new Map(),async()=>{throw Error('quota')},{},ok,st);assert.equal(ok.disabled,false);assert.match(st.textContent,/quota/)}
})
test('resume excludes sends started during load and resumes each wallet',async()=>{
 const source=html.slice(html.indexOf('const _sendsResumed ='),html.indexOf('// Follow',html.indexOf('const _sendsResumed =')))
 const end=source.indexOf('\n}\n')+3
 let tag='one',release,loads=0;const s=store(),live=new Map()
 const api=new Function('walletTag','loadPending','takePending','localStorage','renderHistory','renderBalance','followAddressPayments',source.slice(0,end)+'; return {resumeSends,live:_livePendingIds};')(()=>tag,async()=>{loads++;await new Promise(r=>release=r)},takePending,s,()=>{},()=>{},async()=>null)
 const p=api.resumeSends(); await tick();await putPending(s,tag,{id:'live',state:'asking',at:Date.now()});api.live.set(tag,new Set(['live']));release();await p
 assert.equal(pendingSends(s,tag).length,1);tag='two';const q=api.resumeSends();await tick();release();await q;assert.equal(loads,2)
})
test('startup finally clears restoring after applyLimit or reload throws',async()=>{
 const start=leaf.slice(leaf.indexOf('    S.starting = true'),leaf.indexOf('// The resume pass:'))
 const final=start.match(/finally \{ S.restoring = null; S.starting = false;[^\n]+/)[0]
 for(const step of ['applyLimit','reload']){const S={restoring:{},starting:true};await assert.rejects(new Function('S','render','ctx','return (async()=>{try {throw Error("'+step+'")} '+final+'})()')(S,()=>{},{ }));assert.equal(S.restoring,null);assert.equal(S.starting,false)}
})
test('owed deposits survive transient failures and exclude concurrent runs',async()=>{
 const a=leaf.indexOf('    if (S.depositsOwed &&'),b=leaf.indexOf('    if (S.openSyncDue)',a)
 const S={depositsOwed:true};let release,calls=0,retry
 const run=()=>{calls++;return new Promise((r,j)=>release={r,j})}
 const f=new Function('S','run','log','upkeepSoon','return async()=>{'+leaf.slice(a,b)+'}')(S,run,()=>{},ms=>retry=ms)
 const p=f();await f();assert.equal(calls,1);release.j(Error('transient'));await p;assert.equal(S.depositsOwed,true);assert.equal(retry,30000)
 const q=f();release.r();await q;assert.equal(S.depositsOwed,false)
})
test('manual Join continues after watchtower failure',async()=>{
 const a=leaf.indexOf("          try { await run('set_default_watchtowers'")
 const b=leaf.indexOf('          return info',a)
 let logged=false,continued=false
 await new Function('run','defaultWatchtowers','ctx','log','next','return (async()=>{'+leaf.slice(a,b)+'next()})()')(async()=>{throw Error('offline')},()=>[],{},()=>logged=true,()=>continued=true)
 assert.ok(logged&&continued)
})
