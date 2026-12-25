import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,chmodSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHmac} from 'node:crypto';
import {config,ingress,signed,secretKey,stateStore,addRequest,stageReply,approve,sendApproved,EVENT} from '../lib/core.mjs';
import {makeService,callbackUrl} from '../lib/bridge.mjs';
import {apply,Config} from '../index.js';
const make=()=>{const dir=mkdtempSync(join(tmpdir(),'dot-bridge-fixture-'));chmodSync(dir,0o700);return {dir,c:{enabled:true,ownerId:'1001',selfId:'1002',stateDir:join(dir,'.dsh-dot-qq-bridge'),mcpTokenEnv:'FIXTURE_MCP_TOKEN',onebotTokenEnv:'FIXTURE_ONEBOT_TOKEN',onebotHttp:'http://127.0.0.1:3000',onebotWs:'ws://127.0.0.1:3001',port:43210,callbackHosts:['callback.example.com'],autoReply:false}}};
const ev=(text='/dot hello',mid='123')=>({post_type:'message',message_type:'private',user_id:'1001',self_id:'1002',message_id:mid,message:[{type:'text',data:{text}}]});
const key='whsec_'+Buffer.alloc(32,17).toString('base64');
const sub={name:EVENT,arguments:{},delivery:{mode:'webhook',url:'https://callback.example.com/event',secret:key}};
const rpc=(method,params={})=>({jsonrpc:'2.0',id:1,method,params});
test('default disabled no endpoints or state; invalid enabled config fails',()=>{assert.deepEqual(config({}),{enabled:false});assert.doesNotThrow(()=>apply({},{}));assert.ok(Config['~standard'].validate({enabled:true}).issues);assert.throws(()=>config({...make().c,onebotHttp:'http://example.com'}))});
test('private allowlist and explicit trigger only',()=>{const {dir,c}=make();try{assert.equal(ingress(ev('normal chat'),c),null);assert.equal(ingress({...ev(),message_type:'group'},c),null);assert.equal(ingress({...ev(),user_id:'5'},c),null);assert.equal(ingress({...ev(),self_id:'7'},c),null);assert.equal(ingress(ev('/dot '+'字'.repeat(2000)),c),null);assert.equal(ingress({...ev(),message:[{type:'image'}]},c),null);const req=ingress(ev(),c);assert.equal(req.text,'hello');assert.equal(req.id,ingress(ev(),c).id);assert.notEqual(req.id,ingress(ev('/dot hello','124'),c).id)}finally{rmSync(dir,{recursive:true,force:true})}});
test('standard webhook exact bytes and timestamp',()=>{const body='{"hello":"字"}',sid='a'.repeat(64),h=signed(key,sid,'evt_1',body,100);assert.equal(h['webhook-signature'],'v1,'+createHmac('sha256',Buffer.alloc(32,17)).update('evt_1.100.'+body).digest('base64'));assert.throws(()=>secretKey('whsec_bad'));assert.throws(()=>signed(key,sid,'bad.id',body,100));assert.notEqual(h['webhook-signature'],signed(key,sid,'evt_1',body+' ',100)['webhook-signature'])});
test('durable dedup and one-way uncertain handling',async()=>{const {dir,c}=make();let s=stateStore(c.stateDir);const id=ingress(ev(),c).id;try{assert.equal(addRequest(s,id,'hello').duplicate,false);assert.throws(()=>stateStore(c.stateDir));s.close();s=stateStore(c.stateDir);assert.equal(addRequest(s,id,'hello').duplicate,true);stageReply(s,id,'reply');assert.throws(()=>stageReply(s,id,'changed'));assert.equal(approve(s,id),true);let n=0;assert.equal(await sendApproved(s,id,async()=>{n++;throw Error('lost receipt')}),false);assert.equal(s.read().requests[id].status,'uncertain');assert.equal(await sendApproved(s,id,async()=>{n++}),false);assert.equal(n,1)}finally{s.close();rmSync(dir,{recursive:true,force:true})}});
test('callback strict allowlist and blocked scheme/address',()=>{const {dir,c}=make();try{assert.equal(callbackUrl(sub.delivery.url,c).hostname,'callback.example.com');for(const u of ['http://callback.example.com','https://evil.example.com','https://127.0.0.1','https://callback.example.com:8080','https://x@callback.example.com'])assert.throws(()=>callbackUrl(u,c));}finally{rmSync(dir,{recursive:true,force:true})}});
test('synthetic full lifecycle request->signed event->Dot read->draft->owner approval->OneBot mock; no duplicate',async()=>{const {dir,c}=make();let callbacks=[],replies=[];const s=makeService(c,{mcpToken:'a'.repeat(32),onebotToken:'fixture',noSocket:true,post:async(u,b,h)=>{const obj=JSON.parse(b);callbacks.push({obj,h});return {status:200,body:obj.type==='verification'?JSON.stringify({challenge:obj.challenge}):''}},send:async t=>replies.push(t)});try{
 const list=await s.rpc(rpc('events/list'));assert.equal(list.events[0].name,EVENT);
 await s.rpc(rpc('events/subscribe',sub));assert.equal(callbacks[0].obj.type,'verification');
 await s.onQQ(ev());await s.onQQ(ev());assert.equal(callbacks.length,2);assert.deepEqual(Object.keys(callbacks[1].obj.data),['request_id']);const id=callbacks[1].obj.data.request_id;
 const read=await s.rpc(rpc('tools/call',{name:'qq_dot_read',arguments:{request_id:id}}));assert.equal(JSON.parse(read.content[0].text).text,'hello');
 const draft=await s.rpc(rpc('tools/call',{name:'qq_dot_reply',arguments:{request_id:id,text:'world'}}));assert.equal(JSON.parse(draft.content[0].text).status,'draft');assert.equal(replies.length,0);
 assert.equal(await s.onQQ(ev('/dot-send '+id,'124')),true);assert.deepEqual(replies,['world']);await s.onQQ(ev('/dot-send '+id,'125'));assert.equal(replies.length,1);
 await s.rpc(rpc('events/unsubscribe',{name:EVENT,arguments:{},delivery:{mode:'webhook',url:sub.delivery.url}}));await s.onQQ(ev('/dot another','126'));assert.equal(callbacks.length,2);
 }finally{s.close();rmSync(dir,{recursive:true,force:true})}});
test('wrong verification response never activates; expired and autoReply explicitly opt-in',async()=>{const {dir,c}=make();let replies=0;const s=makeService(c,{mcpToken:'a'.repeat(32),onebotToken:'fixture',post:async()=>({status:200,body:'{"challenge":"wrong"}'}),send:async()=>{replies++}});try{await assert.rejects(()=>s.rpc(rpc('events/subscribe',sub)));assert.equal(s.store.read().subscription,null);await s.onQQ(ev());assert.equal(replies,0)}finally{s.close();rmSync(dir,{recursive:true,force:true})}});


import {mailConfig,envelope,verifyEnvelope,buildEmail,verifiedMailReply} from '../lib/dotmail.mjs';
test('HTTP MCP auth + local discovery, synthetic loopback only',async()=>{
 const {dir,c}=make();const s=makeService(c,{mcpToken:'t'.repeat(32),onebotToken:'fixture',post:async()=>({status:500}),noSocket:true});
 try{await new Promise((res,rej)=>s.server.listen(0,'127.0.0.1',res).once('error',rej));const url='http://127.0.0.1:'+s.server.address().port+'/mcp';const body=JSON.stringify(rpc('events/list'));
 assert.equal((await fetch(url,{method:'POST',body})).status,401);
 const response=await fetch(url,{method:'POST',headers:{authorization:'Bearer '+'t'.repeat(32),'content-type':'application/json'},body});assert.equal(response.status,200);assert.equal((await response.json()).result.events[0].name,EVENT);
 }finally{s.close();rmSync(dir,{recursive:true,force:true})}
});
test('optional Dotmail signed envelope and confirmed sender, no actual SMTP',async()=>{
 const {dir,c}=make();const mail={approvedSender:true,from:'owner@example.com',to:'dot@example.net',replySender:'dot@example.net',smtpHost:'smtp.example.com',smtpPort:465,userEnv:'MAIL_USER',passwordEnv:'MAIL_PASS',envelopeKeyEnv:'MAIL_SIGNING_KEY'};
 assert.throws(()=>mailConfig({...mail,from:'owner@example.com\n'}));assert.throws(()=>mailConfig({...mail,approvedSender:false}));
 const r=ingress(ev(),c),raw=envelope(r.id,r.text,1700000000000,'k'.repeat(32));assert.equal(verifyEnvelope(raw,'k'.repeat(32)),true);assert.equal(verifyEnvelope(raw.replace('hello','world'),'k'.repeat(32)),false);assert.match(buildEmail(mail,r.id,raw),/^From: owner@example.com/);
 let emails=[],qq=[];const s=makeService({...c,transport:'dotmail',mail},{onebotToken:'fixture',mail:{user:'fixture',password:'fixture',key:'k'.repeat(32),send:async x=>emails.push(x)},send:async x=>qq.push(x),noSocket:true});
 try{await s.onQQ(ev());await s.onQQ(ev());assert.equal(emails.length,1);assert.equal(s.store.read().requests[r.id].notify,'delivered');assert.match(emails[0],/To: dot@example.net/);
 assert.throws(()=>verifiedMailReply(mail,{from:'dot@example.net',body:JSON.stringify({request_id:r.id,text:'fake'})}));await assert.rejects(()=>s.onVerifiedMail({authenticated_sender_address:'evil@example.com',body:JSON.stringify({request_id:r.id,text:'fake'})}));
 await s.onVerifiedMail({authenticated_sender_address:'dot@example.net',body:JSON.stringify({request_id:r.id,text:'reply'})});assert.equal(qq.length,0);await s.onQQ(ev('/dot-send '+r.id,'124'));assert.deepEqual(qq,['reply']);
 }finally{s.close();rmSync(dir,{recursive:true,force:true})}
});
test('explicit auto reply only; expiry halts webhook; retry event same ID',async()=>{
 const {dir,c}=make();let time=1700000000000,posts=[],replies=[];const s=makeService({...c,autoReply:true},{mcpToken:'a'.repeat(32),onebotToken:'fixture',now:()=>time,post:async(u,b,h)=>{const x=JSON.parse(b);if(x.type==='verification')return {status:200,body:JSON.stringify({challenge:x.challenge})};posts.push(x);return {status:posts.length===1?500:200,body:''}},send:async x=>replies.push(x)});
 try{await s.rpc(rpc('events/subscribe',{...sub,ttlMs:60000}));await s.onQQ(ev());time+=3000;await s.pump();assert.equal(posts.length,2);assert.equal(posts[0].eventId,posts[1].eventId);const id=posts[1].data.request_id;
 const out=await s.rpc(rpc('tools/call',{name:'qq_dot_reply',arguments:{request_id:id,text:'approved opt-in'}}));assert.equal(JSON.parse(out.content[0].text).status,'sent');assert.deepEqual(replies,['approved opt-in']);time+=60001;await s.onQQ(ev('/dot later','222'));assert.equal(posts.length,2);
 }finally{s.close();rmSync(dir,{recursive:true,force:true})}
});

test('persisted state cannot change owner or transport silently',async()=>{
 const {dir,c}=make();let s=makeService(c,{mcpToken:'a'.repeat(32),onebotToken:'fixture',post:async()=>({status:500})});
 try{await s.onQQ(ev());s.close();assert.throws(()=>makeService({...c,ownerId:'1003'},{mcpToken:'a'.repeat(32),onebotToken:'fixture',post:async()=>({status:500})}));s=makeService(c,{mcpToken:'a'.repeat(32),onebotToken:'fixture',post:async()=>({status:500})});assert.equal(Object.keys(s.store.read().requests).length,1);}
 finally{s.close();rmSync(dir,{recursive:true,force:true})}
});
test('SMTP ambiguous failure status persists and is never retried',async()=>{
 const {dir,c}=make();const mail={approvedSender:true,from:'owner@example.com',to:'dot@example.net',replySender:'dot@example.net',smtpHost:'smtp.example.com',smtpPort:465,userEnv:'MAIL_USER',passwordEnv:'MAIL_PASS',envelopeKeyEnv:'MAIL_SIGNING_KEY'};let n=0;const opts={onebotToken:'fixture',mail:{user:'fixture',password:'fixture',key:'k'.repeat(32),send:async()=>{n++;throw Error('uncertain')}},noSocket:true};let s=makeService({...c,transport:'dotmail',mail},opts);
 try{await s.onQQ(ev());assert.equal(n,1);assert.equal(Object.values(s.store.read().requests)[0].notify,'uncertain');s.close();s=makeService({...c,transport:'dotmail',mail},opts);await s.pump();await s.onQQ(ev());assert.equal(n,1);}finally{s.close();rmSync(dir,{recursive:true,force:true})}
});

test('unsubscribe wins while callback verification is in-flight',async()=>{
 const {dir,c}=make();let start,release;const started=new Promise(r=>start=r),s=makeService(c,{mcpToken:'a'.repeat(32),onebotToken:'fixture',post:async(u,b)=>{const x=JSON.parse(b);if(x.type==='verification'){start();return await new Promise(r=>release=()=>r({status:200,body:JSON.stringify({challenge:x.challenge})}))}return {status:200,body:''}}});
 try{const pending=s.rpc(rpc('events/subscribe',sub));const rejected=assert.rejects(pending);await started;await s.rpc(rpc('events/unsubscribe',{name:EVENT,arguments:{},delivery:{mode:'webhook',url:sub.delivery.url}}));release();await rejected;assert.equal(s.store.read().subscription,null)}
 finally{await s.close();rmSync(dir,{recursive:true,force:true})}
});
test('old 410 cannot revoke refreshed subscription; same event retries with dual signatures',async()=>{
 const {dir,c}=make();let start,release,events=[];const started=new Promise(r=>start=r),key2='whsec_'+Buffer.alloc(32,18).toString('base64');
 const s=makeService(c,{mcpToken:'a'.repeat(32),onebotToken:'fixture',post:async(u,b,h)=>{const x=JSON.parse(b);if(x.type==='verification')return {status:200,body:JSON.stringify({challenge:x.challenge})};events.push({x,h,b});if(events.length===1){start();return await new Promise(r=>release=()=>r({status:410,body:''}))}return {status:200,body:''}}});
 try{await s.rpc(rpc('events/subscribe',sub));const first=s.onQQ(ev());await started;
 await s.rpc(rpc('events/subscribe',{...sub,delivery:{...sub.delivery,secret:key2}}));assert.equal(s.store.read().subscription.secret,key2);release();await first;assert.equal(s.store.read().subscription.secret,key2);await s.pump();
 assert.equal(events.length,2);assert.equal(events[0].x.eventId,events[1].x.eventId);const sig=events[1].h['webhook-signature'];assert.equal(sig.split(' ').length,2);
 const ts=Number(events[1].h['webhook-timestamp']),sid=s.store.read().subscription.id;
 assert.equal(sig,signed(key2,sid,events[1].x.eventId,events[1].b,ts)['webhook-signature']+' '+signed(key,sid,events[1].x.eventId,events[1].b,ts)['webhook-signature']);
 }finally{await s.close();rmSync(dir,{recursive:true,force:true})}
});
test('shutdown drains in-flight QQ send and retains lock through durable outcome',async()=>{
 const {dir,c}=make();let start,release,n=0;const started=new Promise(r=>start=r);
 const deps={mcpToken:'a'.repeat(32),onebotToken:'fixture',post:async(u,b)=>{const x=JSON.parse(b);return {status:200,body:x.type==='verification'?JSON.stringify({challenge:x.challenge}):''}},send:async()=>{n++;start();await new Promise(r=>release=r)}};
 let s=makeService({...c,autoReply:true},deps);
 try{await s.rpc(rpc('events/subscribe',sub));await s.onQQ(ev());const id=ingress(ev(),c).id;
 const pending=s.rpc(rpc('tools/call',{name:'qq_dot_reply',arguments:{request_id:id,text:'confirmed'}}));await started;const closing=s.close();
 assert.throws(()=>stateStore(c.stateDir));await assert.rejects(()=>s.onQQ(ev('/dot next','999')));release();await pending;await closing;
 s=makeService({...c,autoReply:true},deps);assert.equal(s.store.read().requests[id].status,'sent');await s.onQQ(ev());assert.equal(n,1);
 }finally{await s.close();rmSync(dir,{recursive:true,force:true})}
});
test('shutdown drains pending SMTP before unlock, no replay',async()=>{
 const {dir,c}=make();const mail={approvedSender:true,from:'owner@example.com',to:'dot@example.net',replySender:'dot@example.net',smtpHost:'smtp.example.com',smtpPort:465,userEnv:'MAIL_USER',passwordEnv:'MAIL_PASS',envelopeKeyEnv:'MAIL_SIGNING_KEY'};
 let start,release,n=0;const started=new Promise(r=>start=r);const opts={onebotToken:'fixture',mail:{user:'a',password:'b',key:'k'.repeat(32),send:async()=>{n++;start();await new Promise(r=>release=r)}},noSocket:true};
 let s=makeService({...c,transport:'dotmail',mail},opts);
 try{const pending=s.onQQ(ev());await started;const closing=s.close();assert.throws(()=>stateStore(c.stateDir));release();await pending;await closing;s=makeService({...c,transport:'dotmail',mail},opts);await s.onQQ(ev());assert.equal(n,1);assert.equal(Object.values(s.store.read().requests)[0].notify,'delivered')}
 finally{await s.close();rmSync(dir,{recursive:true,force:true})}
});
