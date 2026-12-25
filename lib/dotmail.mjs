import tls from 'node:tls';
import {createHmac,timingSafeEqual} from 'node:crypto';
const fail=()=>{throw Error('invalid or unauthorized mail bridge input')};
const ADDRESS=/^[a-zA-Z0-9.!#$%&'*+/=?^_-]{1,64}@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
export function mailConfig(raw){
 if(!raw||raw.approvedSender!==true||[raw.from,raw.to,raw.replySender].some(x=>typeof x!=='string'||x.trim()!==x)||!ADDRESS.test(raw.from??'')||!ADDRESS.test(raw.to??'')||raw.from.toLowerCase()===raw.to.toLowerCase()||!ADDRESS.test(raw.replySender??''))fail();
 if(typeof raw.smtpHost!=='string'||raw.smtpHost.trim()!==raw.smtpHost||!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(raw.smtpHost)||raw.smtpHost.includes('..')||raw.smtpPort!==465)fail();
 for(const k of ['userEnv','passwordEnv','envelopeKeyEnv'])if(!/^[A-Z_][A-Z0-9_]{0,63}$/.test(raw[k]??''))fail();
 if(Object.keys(raw).some(k=>!['approvedSender','from','to','replySender','smtpHost','smtpPort','userEnv','passwordEnv','envelopeKeyEnv'].includes(k)))fail();
 return Object.freeze({...raw});
}
export function envelope(id,text,created,key){
 if(!/^[a-f0-9]{64}$/.test(id)||typeof text!=='string'||!text.trim()||Buffer.byteLength(text)>4096||!Number.isSafeInteger(created)||typeof key!=='string'||Buffer.byteLength(key)<32)fail();
 const payload=JSON.stringify({version:1,type:'dot.qq.request',request_id:id,occurred_at:new Date(created).toISOString(),text});
 return JSON.stringify({payload,signature:createHmac('sha256',key).update(payload).digest('hex')});
}
export function verifyEnvelope(raw,key){
 try{const x=JSON.parse(raw);if(Object.keys(x).length!==2||typeof x.payload!=='string'||!/^([a-f0-9]{64})$/.test(x.signature)||Buffer.byteLength(x.payload)>8192)return false;
 return timingSafeEqual(Buffer.from(x.signature,'hex'),createHmac('sha256',key).update(x.payload).digest())}catch{return false}
}
export function buildEmail(c,id,body){
 const b=Buffer.from(body).toString('base64').match(/.{1,76}/g).join('\r\n');
 return ['From: '+c.from,'To: '+c.to,'Subject: Explicit QQ request for owner Dot','Message-ID: <dot-qq-'+id+'@'+c.from.split('@')[1]+'>','Date: '+new Date().toUTCString(),'MIME-Version: 1.0','Content-Type: text/plain; charset=utf-8','Content-Transfer-Encoding: base64','',b].join('\r\n');
}
export async function smtpSend(c,email,credentials){
 const {user,password}=credentials;
 if(typeof user!=='string'||typeof password!=='string'||!user||!password||user.length>512||password.length>512||/[\r\n\0]/.test(user+password))fail();
 const socket=tls.connect({host:c.smtpHost,port:465,servername:c.smtpHost,rejectUnauthorized:true,minVersion:'TLSv1.2'});
 let buffer='',lines=[],waiting=null,failed=false;
 const abort=e=>{failed=true;waiting?.reject(e);waiting=null;socket.destroy()};
 const deadline=setTimeout(()=>abort(Error('SMTP absolute deadline')),30000);socket.setTimeout(15000,()=>abort(Error('SMTP timeout')));
 socket.on('error',abort);socket.on('close',()=>{if(waiting)abort(Error('SMTP connection closed'))});
 function consume(){
  if(!waiting)return;
  while(lines.length){const line=lines.shift();if(!/^\d{3}[- ]/.test(line))return abort(Error('SMTP protocol error'));
   if(line[3]===' '){const w=waiting;waiting=null;if(Number(line.slice(0,3))!==w.code){w.reject(Error('SMTP response rejected'));return}w.resolve();return;}}
 }
 socket.on('data',chunk=>{buffer+=chunk.toString('utf8');if(Buffer.byteLength(buffer)>16384)return abort(Error('SMTP response cap'));let i;while((i=buffer.indexOf('\r\n'))>=0){lines.push(buffer.slice(0,i));buffer=buffer.slice(i+2);if(lines.length>128)return abort(Error('SMTP response cap'));}consume();});
 const expect=code=>new Promise((resolve,reject)=>{if(failed||waiting)return reject(Error('SMTP failed'));waiting={code,resolve,reject};consume()});
 const cmd=async(s,code)=>{if(/[\r\n]/.test(s))fail();socket.write(s+'\r\n');await expect(code)};
 try{
  await expect(220);await cmd('EHLO dot-qq-bridge.local',250);
  await cmd('AUTH PLAIN '+Buffer.from('\0'+user+'\0'+password).toString('base64'),235);
  await cmd('MAIL FROM:<'+c.from+'>',250);await cmd('RCPT TO:<'+c.to+'>',250);await cmd('DATA',354);
  socket.write(email.replace(/^\./gm,'..')+'\r\n.\r\n');await expect(250);
  socket.end('QUIT\r\n');return true;
 }catch{socket.destroy();throw Error('SMTP unconfirmed; never retry automatically');}finally{clearTimeout(deadline);}
}
export function mailTransport(c,deps={}){
 const user=deps.user??process.env[c.userEnv],password=deps.password??process.env[c.passwordEnv],key=deps.key??process.env[c.envelopeKeyEnv];
 if(!user||!password||!key||Buffer.byteLength(key)<32)fail();
 const send=deps.send??((mail)=>smtpSend(c,mail,{user,password}));
 return async r=>send(buildEmail(c,r.id,envelope(r.id,r.text,r.created,key)));
}
// Not a MIME/IMAP parser: only the trusted provider adapter may call this.
// A raw From header, or arbitrary caller-supplied JSON, is never sufficient.
export function verifiedMailReply(c,message){
 if(!message||message.authenticated_sender_address!==c.replySender||typeof message.body!=='string'||Buffer.byteLength(message.body)>8192)fail();
 const p=JSON.parse(message.body);if(Object.keys(p).length!==2||!/^([a-f0-9]{64})$/.test(p.request_id??'')||typeof p.text!=='string'||!p.text.trim()||Buffer.byteLength(p.text)>4096)fail();
 return {id:p.request_id,text:p.text};
}

