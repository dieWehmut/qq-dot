import {mailConfig} from './dotmail.mjs';
import { createHash,createHmac,randomBytes,timingSafeEqual } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, openSync, closeSync, fsyncSync, renameSync, unlinkSync, readFileSync, writeFileSync, realpathSync, constants } from 'node:fs';
import { dirname,basename,join,isAbsolute,resolve } from 'node:path';
export const MAX_TEXT=4096;
export const EVENT='qq.dot.requested';
export const ID=/^[1-9]\d{0,17}$/;
const HASH=/^[a-f0-9]{64}$/;
const fail=()=>{throw Error('invalid or unauthorized bridge input')};
const hash=s=>createHash('sha256').update(s).digest('hex');
export function eq(a,b){ const x=Buffer.from(String(a)),y=Buffer.from(String(b));return x.length===y.length&&timingSafeEqual(x,y); }
export function config(raw={}){
  if(!raw||typeof raw!=='object'||Array.isArray(raw))fail();
  if(raw.enabled!==true)return Object.freeze({enabled:false});
  const keys=['enabled','ownerId','selfId','stateDir','mcpTokenEnv','onebotTokenEnv','onebotHttp','onebotWs','port','callbackHosts','autoReply','transport','mail'];
  if(Object.keys(raw).some(k=>!keys.includes(k)))fail();
  for(const k of ['ownerId','selfId'])if(typeof raw[k]!=='string'||raw[k].trim()!==raw[k]||!ID.test(raw[k])||!Number.isSafeInteger(Number(raw[k])))fail();
  if(raw.ownerId===raw.selfId||!isAbsolute(raw.stateDir??'')||resolve(raw.stateDir)!==raw.stateDir||basename(raw.stateDir)!=='.dsh-dot-qq-bridge')fail();
  const transport=raw.transport??'mcp';if(!['mcp','dotmail'].includes(transport))fail();
  for(const k of transport==='mcp'?['mcpTokenEnv','onebotTokenEnv']:['onebotTokenEnv'])if(!/^[A-Z_][A-Z0-9_]{0,63}$/.test(raw[k]??''))fail();
  const local=(u,schemes)=>{let x=new URL(u);if(!schemes.includes(x.protocol)||!['127.0.0.1','localhost','[::1]'].includes(x.hostname)||x.username||x.password||x.search||x.hash)fail();return x.toString().replace(/\/$/,'');};
  if(transport==='mcp'&&(!Array.isArray(raw.callbackHosts)||raw.callbackHosts.length<1||raw.callbackHosts.length>8||raw.callbackHosts.some(x=>typeof x!=='string'||x.trim()!==x||!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(x)||x.includes('..'))))fail();
  if(transport==='mcp'&&(!Number.isInteger(raw.port)||raw.port<1024||raw.port>65535))fail();
  if(raw.autoReply!==undefined&&typeof raw.autoReply!=='boolean')fail();
  return Object.freeze({...raw,onebotHttp:local(raw.onebotHttp,['http:']),onebotWs:local(raw.onebotWs,['ws:']),transport,mail:transport==='dotmail'?mailConfig(raw.mail):undefined,callbackHosts:Object.freeze([...(raw.callbackHosts??[])]),autoReply:raw.autoReply===true});
}
export function ingress(e,c){
  if(!c.enabled||e?.post_type!=='message'||e.message_type!=='private'||e.sub_type==='group')return null;
  const uid=String(e.user_id??''),sid=String(e.self_id??''),mid=String(e.message_id??'');
  if(uid!==c.ownerId||sid!==c.selfId||uid===sid||!ID.test(uid)||!/^[-]?\d{1,18}$/.test(mid))return null;
  // No CQ markup, images, forwards or attachments. Only structured text.
  if(!Array.isArray(e.message)||e.message.length!==1||e.message[0]?.type!=='text')return null;
  const body=e.message[0]?.data?.text;
  if(typeof body!=='string'||Buffer.byteLength(body)>MAX_TEXT||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(body))return null;
  const cmd=body.trim().match(/^\/dot-send ([a-f0-9]{64})$/);
  if(cmd)return {kind:'approve',id:cmd[1],receipt:hash(uid+':'+mid)};
  if(!/^\/dot\s+/.test(body))return null;
  const text=body.replace(/^\/dot\s+/,'').trim();if(!text)return null;
  return {kind:'request',id:hash(uid+':'+mid),text};
}
export function secretKey(secret){
 if(typeof secret!=='string'||!/^whsec_[A-Za-z0-9+/]+={0,2}$/.test(secret))fail();
 const s=secret.slice(6),key=Buffer.from(s,'base64');
 if(key.length<24||key.length>64||key.toString('base64')!==s)fail();return key;
}
export function signed(secret,subId,eventId,body,timestamp=Math.floor(Date.now()/1000)){
 if(!/^[A-Za-z0-9_-]{1,128}$/.test(eventId)||!HASH.test(subId)||typeof body!=='string'||Buffer.byteLength(body)>262144||!Number.isSafeInteger(timestamp))fail();
 return {'content-type':'application/json','webhook-id':eventId,'webhook-timestamp':String(timestamp),'webhook-signature':'v1,'+createHmac('sha256',secretKey(secret)).update(eventId+'.'+timestamp+'.').update(body).digest('base64'),'x-mcp-subscription-id':subId};
}
function safeDir(d){
 if(!existsSync(d))mkdirSync(d,{mode:0o700});
 const st=lstatSync(d);if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==process.getuid()||(st.mode&0o077))fail();
}
export function stateStore(dir){
 // Require a preexisting private parent; no following symlinks; one process owns this state.
 const parent=lstatSync(dirname(dir));if(realpathSync(dirname(dir))!==dirname(dir)||!parent.isDirectory()||parent.isSymbolicLink()||parent.uid!==process.getuid()||(parent.mode&0o022))fail();
 safeDir(dir);const path=join(dir,'state.json'),lock=join(dir,'lock');
 const lockfd=openSync(lock,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600);
 closeSync(lockfd);
 let closed=false,state={v:1,requests:{},subscription:null,generation:0,pendingId:null};
 try{
 if(existsSync(path)){const st=lstatSync(path);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.uid!==process.getuid()||(st.mode&0o077)||st.size>4*1024*1024)fail();state=JSON.parse(readFileSync(path,'utf8'));if(state.v!==1||typeof state.requests!=='object')fail();}
 if(!Number.isSafeInteger(state.generation))state.generation=0;if(state.subscription&&!Number.isSafeInteger(state.subscription.generation)){state.subscription.generation=state.generation;}state.pendingId=null;
 // Crash in the non-idempotent OneBot send is uncertain, never retry automatically.
 for(const r of Object.values(state.requests))if(r.status==='sending')r.status='uncertain';
 for(const r of Object.values(state.requests))if(r.notify==='mail-sending')r.notify='uncertain';
 }catch(e){unlinkSync(lock);throw e}
 function write(s){
 const b=Buffer.from(JSON.stringify(s));if(b.length>4*1024*1024)fail();
 const tmp=join(dir,'.tmp-'+randomBytes(8).toString('hex'));const fd=openSync(tmp,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600);
 try{writeFileSync(fd,b);fsyncSync(fd);}finally{closeSync(fd);}
 renameSync(tmp,path);const dfd=openSync(dir,'r');try{fsyncSync(dfd);}finally{closeSync(dfd);}
 }
 function update(fn){if(closed)fail();const draft=structuredClone(state);const result=fn(draft);write(draft);state=draft;return result}
 write(state);
 return {read:()=>{if(closed)fail();return structuredClone(state)},update,close:()=>{if(!closed){closed=true;unlinkSync(lock)}}};
}
export function addRequest(store,id,text,now=Date.now()){
 if(!HASH.test(id)||typeof text!=='string'||!text.trim()||Buffer.byteLength(text)>MAX_TEXT)fail();
 return store.update(s=>{if(s.requests[id])return {duplicate:true};
 if(Object.keys(s.requests).length>=500)fail();
 s.requests[id]={id,text,created:now,status:'queued',notify:'pending',attempts:0,nextAt:now};return {duplicate:false,id}});
}
export function stageReply(store,id,text){
 if(!HASH.test(id)||typeof text!=='string'||!text.trim()||Buffer.byteLength(text)>MAX_TEXT)fail();
 return store.update(s=>{const r=s.requests[id];if(!r||!['queued','draft'].includes(r.status))fail();
 if(r.reply!==undefined&&r.reply!==text)fail();r.reply=text;r.status='draft';return {id,status:'draft'}});
}
export function approve(store,id){return store.update(s=>{const r=s.requests[id];if(!r||r.status!=='draft')return false;r.status='approved';return true;})}
export async function sendApproved(store,id,send){const r=store.read().requests[id];if(!r||r.status!=='approved')return false;
 store.update(s=>{if(s.requests[id].status!=='approved')fail();s.requests[id].status='sending'});
 try{await send(r.reply);store.update(s=>{s.requests[id].status='sent';delete s.requests[id].text;delete s.requests[id].reply});return true;}
 catch{store.update(s=>{s.requests[id].status='uncertain'});return false;}
}
export function subscriptionId(principal,url){return hash(principal+'\n'+EVENT+'\n'+url)}

