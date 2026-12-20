import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const html=readFileSync(new URL('./index.html', import.meta.url),'utf8')
const source=html.slice(html.indexOf('async function requestFaucet('),html.indexOf('// BTC from the faucet (testnet4)'))
for(const mode of ['open','failed','refused','timeout','null','unjoined','switch','lock','switch-status','lock-status','paid-throw']) test(`startup faucet: ${mode}`,async()=>{
  let opened=mode==='paid-throw', time=0, tag='old'
  const requests=[], buttons=[{disabled:false},{disabled:false}], status={textContent:''}
  Object.defineProperty(status,'innerHTML',{set(value){this.textContent=value.replace(/<[^>]*>/g,'')}})
  const switched=mode.startsWith('switch'), locked=mode.startsWith('lock')
  const api={opening:()=>!['unjoined','failed'].includes(mode),isOpen:()=>opened,joinError:()=>['failed','paid-throw'].includes(mode)?new Error('open failed'):null,
    receiveCode:async()=>({text:'receive-code',owner:'owner'}),forgetCode(){},takeIn:async()=>{if(mode==='paid-throw')throw new Error('take-in failed');return true}}
  const deps={installLock:f=>{deps.lock=f},addrIndex:null,walletTag:()=>tag,leavesApi:mode==='null'?null:api,document:{querySelectorAll:()=>buttons,createTextNode:()=>({})},$:()=>status,
    devMode:()=>false,Date:{now:()=>time},setTimeout:(f,ms)=>{if(ms===100){time+=ms;if(switched||locked){if(switched)tag='new';else deps.lock();if(mode.endsWith('-status'))status.textContent='new session';}if(mode!=='timeout')opened=true;}f()},
    setInterval:()=>0,clearInterval(){},markFaucet(){buttons.forEach(button=>button.disabled=false)},console:{info(){},warn(){}},
    askFaucetFor:async b=>{requests.push(b);if(mode==='refused'&&b.request)throw Object.assign(new Error('code refused'),{status:400});return {amount:1,asset:'X',txid:'tx'}},
    wollet:{address:()=>({address:()=>({toUnconfidential:()=>({toString:()=> 'chain-address'})})})},
    DEFAULT_WORDS:{faucetReceived:()=> 'received'},renderBalance(){},renderReceive(){},sync(){},txLink:()=>({})}
  status.appendChild=()=>{}
  await new Function(...Object.keys(deps),`let _recvCode,_faucetWaiting,_faucetWatch; installLock(()=>{wollet=null}); ${source}; return requestFaucet('X')`)(...Object.values(deps))
  if(mode==='open')assert.deepEqual(requests,[{request:'receive-code',asset:'X'}])
  if(['failed','refused','null','unjoined'].includes(mode))assert.equal(requests.at(-1).address,'chain-address')
  if(mode==='timeout'||switched||locked)assert.deepEqual(requests,[])
  if(switched||locked){
    assert.ok(buttons.every(button=>button.disabled===false))
    assert.equal(status.textContent,mode.endsWith('-status')?'new session':'')
  }
  if(['null','unjoined'].includes(mode))assert.equal(time,0)
  if(mode==='paid-throw')assert.deepEqual(requests,[{request:'receive-code',asset:'X'}])
})
