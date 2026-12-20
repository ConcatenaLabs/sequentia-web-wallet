import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const html=readFileSync(new URL('./index.html', import.meta.url),'utf8')
const source=html.slice(html.indexOf('async function requestFaucet('),html.indexOf('// BTC from the faucet (testnet4)'))
for(const mode of ['open','failed','refused','timeout']) test(`startup faucet: ${mode}`,async()=>{
  let opened=false, time=0
  const requests=[], status={}
  const api={isOpen:()=>opened,joinError:()=>mode==='failed'?new Error('open failed'):null,
    receiveCode:async()=>({text:'receive-code',owner:'owner'}),forgetCode(){},takeIn:async()=>true}
  const deps={addrIndex:null,leavesApi:api,document:{querySelectorAll:()=>[],createTextNode:()=>({})},$:()=>status,
    devMode:()=>false,Date:{now:()=>time},setTimeout:(f,ms)=>{time+=ms;if(mode!=='timeout')opened=true;f()},
    setInterval:()=>0,clearInterval(){},markFaucet(){},console:{info(){},warn(){}},
    askFaucetFor:async b=>{requests.push(b);if(mode==='refused'&&b.request)throw Object.assign(new Error('code refused'),{status:400});return {amount:1,asset:'X',txid:'tx'}},
    wollet:{address:()=>({address:()=>({toUnconfidential:()=>({toString:()=> 'chain-address'})})})},
    DEFAULT_WORDS:{faucetReceived:()=> 'received'},renderBalance(){},renderReceive(){},sync(){},txLink:()=>({})}
  status.appendChild=()=>{}
  await new Function(...Object.keys(deps),`let _recvCode,_faucetWaiting,_faucetWatch; ${source}; return requestFaucet('X')`)(...Object.values(deps))
  if(mode==='open')assert.deepEqual(requests,[{request:'receive-code',asset:'X'}])
  if(mode==='failed'||mode==='refused')assert.equal(requests.at(-1).address,'chain-address')
  if(mode==='timeout')assert.deepEqual(requests,[])
})
