const escapeHtml=s=>String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const brandedEmail=(subject,body)=>`<!doctype html><html lang="en"><body style="margin:0;background:#f1f1f1;font-family:Arial,sans-serif;color:#242424"><table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center" style="padding:24px 12px"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background:white"><tr><td style="background:#202124;color:white;padding:28px;border-bottom:4px solid #c6a46b"><div style="font-size:24px;font-weight:bold">TIME CONSTRUCTION LLC</div><div style="color:#dfc18c;font-size:12px;letter-spacing:2px">TILE &amp; STONE FINISHING</div></td></tr><tr><td style="padding:28px"><h1 style="font-size:21px;line-height:1.4">${escapeHtml(subject)}</h1><div style="font-size:15px;line-height:1.65;overflow-wrap:anywhere">${escapeHtml(body).replace(/\n/g,"<br>")}</div></td></tr><tr><td style="background:#202124;color:#eee;padding:22px;font-size:13px;line-height:1.6">Precision in Every Detail<br>Anchorage, Alaska · Licensed, Bonded &amp; Insured<br><a style="color:#dfc18c" href="https://timeconstructionllc.com">timeconstructionllc.com</a></td></tr></table></td></tr></table></body></html>`;
const ownerEmail="timeconstruction907@gmail.com";
const validEmail=s=>typeof s==="string"&&s.length<=254&&/^[^\s@,<>]+@[^\s@,<>]+\.[^\s@,<>]+$/.test(s);
async function notify(env,kind,data,id){
 const send=async (to,subject,body,replyTo,suffix)=>{
  if(!env.RESEND_API_KEY)throw Error("Email configuration missing");
  const res=await fetch("https://api.resend.com/emails",{method:"POST",headers:{Authorization:"Bearer "+env.RESEND_API_KEY,"Content-Type":"application/json","Idempotency-Key":id+"-"+suffix},body:JSON.stringify({from:"Time Construction LLC <notifications@timeconstructionllc.com>",to:[to],subject,text:body,html:brandedEmail(subject,body),reply_to:replyTo}),signal:AbortSignal.timeout(10000)});
  if(!res.ok)throw Error("Email provider status "+res.status);
 };
 const sendOwner=async (...args)=>{
  for(let attempt=0;attempt<3;attempt++){
   try{await send(...args);return;}catch(error){
    if(attempt===2||!(/Email provider status (429|5\d\d)$/.test(error.message)||error.name==="TimeoutError"||error.name==="AbortError"||error instanceof TypeError))throw error;
    await new Promise(resolve=>setTimeout(resolve,1000*(attempt+1)));
   }
  }
 };
 const estimate=kind==="estimate";
 const details=Object.entries(data).map(([k,v])=>k+": "+v).join("\n");
 const jobs=[sendOwner(ownerEmail,estimate?"New estimate request — Time Construction LLC":"New customer review — Time Construction LLC",details+"\n\nOwner dashboard: https://timeconstructionllc.com/owner/",validEmail(data.email)?data.email:ownerEmail,"owner")];
 // Limit automated acknowledgments per recipient; never suppress the owner's lead notification.
 let allowCustomer=false;
 if(estimate&&validEmail(data.email)){
  try{
   const recipient=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(data.email.toLowerCase())))).map(b=>b.toString(16).padStart(2,"0")).join("");
   const now=Math.floor(Date.now()/1000);
   await env.DB.prepare("CREATE TABLE IF NOT EXISTS acknowledgment_limits (recipient_hash TEXT PRIMARY KEY, last_sent INTEGER NOT NULL)").run();
   const claim=await env.DB.prepare("INSERT INTO acknowledgment_limits (recipient_hash,last_sent) VALUES (?,?) ON CONFLICT(recipient_hash) DO UPDATE SET last_sent=excluded.last_sent WHERE last_sent<=? RETURNING last_sent").bind(recipient,now,now-3600).first();
   allowCustomer=!!claim;
   await env.DB.prepare("DELETE FROM acknowledgment_limits WHERE last_sent<?").bind(now-86400).run();
  }catch{console.error("Acknowledgment protection unavailable",id);}
 }
 if(allowCustomer)jobs.push(send(data.email,"We received your estimate request — Time Construction LLC","Thank you for contacting Time Construction LLC!\n\nWe have received your estimate request and appreciate your interest in our services. We will personally contact you as soon as possible to discuss your project.\n\nTime Construction LLC\nPrecision in Every Detail\nLicensed, Bonded & Insured",ownerEmail,"customer"));
 const results=await Promise.allSettled(jobs);
 for(const result of results)if(result.status==="rejected")console.error("Notification failed",id,result.reason.message);
 try{await env.DB.prepare("CREATE TABLE IF NOT EXISTS notification_status (id TEXT PRIMARY KEY, status TEXT NOT NULL)").run();await env.DB.prepare("INSERT INTO notification_status(id,status) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status").bind(id,results[0].status==="fulfilled"?"accepted":"failed").run();}catch{console.error("Notification status save failed",id);}
}
export async function onRequestPost({request,env,waitUntil}) {
 const reply=(data,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
 if(!env.DB)return reply({error:"Storage unavailable"},503);
 if(request.headers.get("Origin")!==new URL(request.url).origin)return reply({error:"Invalid origin"},403);
 if(!(request.headers.get("Content-Type")||"").startsWith("application/json"))return reply({error:"Invalid content type"},415);
 try {
 const declared=Number(request.headers.get("Content-Length")||0);
 if(declared>16000)return reply({error:"Too large"},413);
 const reader=request.body?.getReader();
 if(!reader)return reply({error:"Missing body"},400);
 const decoder=new TextDecoder();let raw="",bytes=0;
 while(true){const {done,value}=await reader.read();if(done)break;bytes+=value.byteLength;if(bytes>16000){await reader.cancel();return reply({error:"Too large"},413);}raw+=decoder.decode(value,{stream:true});}
 raw+=decoder.decode();
 let d;try{d=JSON.parse(raw);}catch{return reply({error:"Invalid JSON"},400);} if(!d||!["estimate","review"].includes(d.kind))return reply({error:"Invalid request"},400);
 const fields=d.kind==="estimate"?["name","email","phone","location","service","referral","referral_detail","contact_method","details","utm_source","utm_medium","utm_campaign","utm_content"]:["name","rating","city","review","permission"];
 const clean={}; for(const k of fields){if(typeof d[k]==="string")clean[k]=d[k].trim().slice(0,4000);}
 if(!clean.name||(d.kind==="estimate"?(!clean.phone||!clean.details||!clean.referral):(!clean.review||!["1","2","3","4","5"].includes(clean.rating))))return reply({error:"Missing required fields"},400);
 if(d.website) return reply({error:"Invalid submission"},400);
 if(d.kind==="estimate"&&clean.email&&!validEmail(clean.email))return reply({error:"Invalid email"},400);
 if(d.kind==="estimate"&&(clean.phone.replace(/\D/g,"").length<7||clean.phone.replace(/\D/g,"").length>15))return reply({error:"Invalid phone"},400);
 if(!env.TURNSTILE_SECRET_KEY)return reply({error:"Security verification unavailable"},503);
 if(typeof d.turnstileToken!=="string"||!d.turnstileToken||d.turnstileToken.length>2048)return reply({error:"Security verification required"},403);
 const ip=request.headers.get("CF-Connecting-IP");
 let verified;
 try{
  const params=new URLSearchParams({secret:env.TURNSTILE_SECRET_KEY,response:d.turnstileToken});
  if(ip)params.set("remoteip",ip);
  const check=await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify",{method:"POST",body:params,signal:AbortSignal.timeout(8000)});
  if(!check.ok)return reply({error:"Security verification unavailable"},503);
  verified=await check.json();
 }catch{return reply({error:"Security verification unavailable"},503);}
 if(verified.success!==true||verified.action!==d.kind||!["timeconstructionllc.com","www.timeconstructionllc.com"].includes(verified.hostname))return reply({error:"Security verification failed"},403);
 if(ip){
 const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(ip+"|"+new Date().toISOString().slice(0,10))))).map(b=>b.toString(16).padStart(2,"0")).join("");
 const now=Math.floor(Date.now()/1000);
 await env.DB.prepare("CREATE TABLE IF NOT EXISTS submission_limits (ip_hash TEXT PRIMARY KEY, window_start INTEGER NOT NULL, hits INTEGER NOT NULL)").run();
 const limit=await env.DB.prepare("INSERT INTO submission_limits (ip_hash,window_start,hits) VALUES (?,?,1) ON CONFLICT(ip_hash) DO UPDATE SET hits=CASE WHEN window_start<=? THEN 1 ELSE hits+1 END, window_start=CASE WHEN window_start<=? THEN excluded.window_start ELSE window_start END RETURNING hits").bind(hash,now,now-600,now-600).first();
 if(limit.hits>5)return reply({error:"Too many requests"},429);
 await env.DB.prepare("DELETE FROM submission_limits WHERE window_start<?").bind(now-86400).run();
 }
 await env.DB.prepare("CREATE TABLE IF NOT EXISTS submissions (id TEXT PRIMARY KEY, kind TEXT NOT NULL, created_at TEXT NOT NULL, payload TEXT NOT NULL)").run();
 const id=crypto.randomUUID(); await env.DB.prepare("INSERT INTO submissions (id,kind,created_at,payload) VALUES (?,?,?,?)").bind(id,d.kind,new Date().toISOString(),JSON.stringify(clean)).run();
 waitUntil(notify(env,d.kind,clean,id).catch(()=>console.error('Notification task failed',id)));
 return reply({ok:true,id},201);
 }catch(e){return reply({error:"Unable to save submission"},503);}
}
