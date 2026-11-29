const ownerEmail="timeconstruction907@gmail.com";
const validEmail=s=>typeof s==="string"&&s.length<=254&&/^[^\s@,<>]+@[^\s@,<>]+\.[^\s@,<>]+$/.test(s);
async function notify(env,kind,data,id){
 const send=async (to,subject,body,replyTo,suffix)=>{
  if(!env.RESEND_API_KEY)throw Error("Email configuration missing");
  const res=await fetch("https://api.resend.com/emails",{method:"POST",headers:{Authorization:"Bearer "+env.RESEND_API_KEY,"Content-Type":"application/json","Idempotency-Key":id+"-"+suffix},body:JSON.stringify({from:"Time Construction LLC <notifications@timeconstructionllc.com>",to:[to],subject,text:body,reply_to:replyTo}),signal:AbortSignal.timeout(10000)});
  if(!res.ok)throw Error("Email provider status "+res.status);
 };
 const estimate=kind==="estimate";
 const details=Object.entries(data).map(([k,v])=>k+": "+v).join("\n");
 const jobs=[send(ownerEmail,estimate?"New estimate request — Time Construction LLC":"New customer review — Time Construction LLC",details+"\n\nOwner dashboard: https://timeconstructionllc.com/owner/",validEmail(data.email)?data.email:ownerEmail,"owner")];
 if(estimate&&validEmail(data.email))jobs.push(send(data.email,"We received your estimate request — Time Construction LLC","Thank you for contacting Time Construction LLC!\n\nWe have received your estimate request and appreciate your interest in our services. We will personally contact you as soon as possible to discuss your project.\n\nTime Construction LLC\nPrecision in Every Detail\nLicensed, Bonded & Insured",ownerEmail,"customer"));
 const results=await Promise.allSettled(jobs);
 for(const result of results)if(result.status==="rejected")console.error("Notification failed",id,result.reason.message);
}
export async function onRequestPost({request,env,waitUntil}) {
 const reply=(data,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
 if(!env.DB)return reply({error:"Storage unavailable"},503);
 if(request.headers.get("Origin")!==new URL(request.url).origin)return reply({error:"Invalid origin"},403);
 if(!(request.headers.get("Content-Type")||"").startsWith("application/json"))return reply({error:"Invalid content type"},415);
 try {
 const raw=await request.text(); if(raw.length>16000)return reply({error:"Too large"},413);
 const d=JSON.parse(raw); if(!d||!["estimate","review"].includes(d.kind))return reply({error:"Invalid request"},400);
 const fields=d.kind==="estimate"?["name","email","phone","location","service","referral","referral_detail","contact_method","details","utm_source","utm_medium","utm_campaign","utm_content"]:["name","rating","city","review","permission"];
 const clean={}; for(const k of fields){if(typeof d[k]==="string")clean[k]=d[k].trim().slice(0,4000);}
 if(!clean.name||(d.kind==="estimate"?(!clean.phone||!clean.details||!clean.referral):(!clean.review||!["1","2","3","4","5"].includes(clean.rating))))return reply({error:"Missing required fields"},400);
 await env.DB.prepare("CREATE TABLE IF NOT EXISTS submissions (id TEXT PRIMARY KEY, kind TEXT NOT NULL, created_at TEXT NOT NULL, payload TEXT NOT NULL)").run();
 const id=crypto.randomUUID(); await env.DB.prepare("INSERT INTO submissions (id,kind,created_at,payload) VALUES (?,?,?,?)").bind(id,d.kind,new Date().toISOString(),JSON.stringify(clean)).run();
 waitUntil(notify(env,d.kind,clean,id).catch(()=>console.error('Notification task failed',id)));
 return reply({ok:true,id},201);
 }catch(e){return reply({error:"Unable to save submission"},503);}
}
