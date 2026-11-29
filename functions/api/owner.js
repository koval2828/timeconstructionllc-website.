const cookieName="__Host-owner_session";
const digest=async s=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s))),b=>b.toString(16).padStart(2,"0")).join("");
const sessionId=r=>r.headers.get("Cookie")?.split(";").map(s=>s.trim()).find(s=>s.startsWith(cookieName+"="))?.slice(cookieName.length+1)||"";
const table=env=>env.DB.prepare("CREATE TABLE IF NOT EXISTS owner_sessions (id TEXT PRIMARY KEY, expires INTEGER NOT NULL)").run();
async function authorized(request,env){
 if(request.headers.get("Authorization")==="Bearer "+env.OWNER_TOKEN)return true;
 const id=sessionId(request);if(!/^[a-f0-9]{64}$/.test(id))return false;
 await table(env);return !!(await env.DB.prepare("SELECT id FROM owner_sessions WHERE id=? AND expires>?").bind(await digest(id+env.OWNER_TOKEN),Date.now()).first());
}
export async function onRequestGet({request,env}) {
 const reply=(data,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}});
 if(!env.OWNER_TOKEN||!env.DB)return reply({error:"Owner access or database not configured"},503);
 if(!await authorized(request,env))return reply({error:"Unauthorized"},401);
 try{await env.DB.prepare("CREATE TABLE IF NOT EXISTS submissions (id TEXT PRIMARY KEY, kind TEXT NOT NULL, created_at TEXT NOT NULL, payload TEXT NOT NULL)").run();
 const {results}=await env.DB.prepare("SELECT id,kind,created_at,payload FROM submissions ORDER BY created_at DESC LIMIT 500").all();
 await env.DB.prepare("CREATE TABLE IF NOT EXISTS owner_status (id TEXT PRIMARY KEY, status TEXT NOT NULL)").run();const {results:statuses}=await env.DB.prepare("SELECT id,status FROM owner_status").all();const map=new Map(statuses.map(x=>[x.id,x.status]));return reply({rows:results.map(r=>({...r,payload:JSON.parse(r.payload),status:map.get(r.id)||"new"}))});}catch{return reply({error:"Database unavailable"},503);}
}
export async function onRequestPost({request,env}){
const reply=(d,status=200)=>Response.json(d,{status,headers:{"Cache-Control":"no-store"}});
if(!env.OWNER_TOKEN||!env.DB)return reply({error:"Not configured"},503);
if(request.headers.get("Origin")!==new URL(request.url).origin||!await authorized(request,env))return reply({error:"Unauthorized"},401);
try{const d=await request.json();
if(d.action==="login"){
 if(request.headers.get("Authorization")!=="Bearer "+env.OWNER_TOKEN)return reply({error:"Unauthorized"},401);
 await table(env);await env.DB.prepare("DELETE FROM owner_sessions WHERE expires<=? OR id=?").bind(Date.now(),await digest(sessionId(request)+env.OWNER_TOKEN)).run();
 const id=Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,"0")).join("");
 const seconds=d.remember?2592000:43200;
 await env.DB.prepare("INSERT INTO owner_sessions(id,expires) VALUES(?,?)").bind(await digest(id+env.OWNER_TOKEN),Date.now()+seconds*1000).run();
 return Response.json({ok:true},{headers:{"Cache-Control":"no-store","Set-Cookie":cookieName+"="+id+"; Path=/; Secure; HttpOnly; SameSite=Strict"+(d.remember?"; Max-Age="+seconds:"")}});
}
if(d.action==="logout"){await table(env);await env.DB.prepare("DELETE FROM owner_sessions WHERE id=?").bind(await digest(sessionId(request)+env.OWNER_TOKEN)).run();return Response.json({ok:true},{headers:{"Cache-Control":"no-store","Set-Cookie":cookieName+"=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0"}});}
const row=await env.DB.prepare("SELECT kind FROM submissions WHERE id=?").bind(d.id).first();if(!row||!(row.kind==="estimate"?["new","contacted","scheduled","completed","paid"]:row.kind==="review"?["new","verified","archived"]:[]).includes(d.status))return reply({error:"Invalid status"},400);
await env.DB.prepare("CREATE TABLE IF NOT EXISTS owner_status (id TEXT PRIMARY KEY, status TEXT NOT NULL)").run();await env.DB.prepare("INSERT INTO owner_status(id,status) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status").bind(d.id,d.status).run();return reply({ok:true});}catch{return reply({error:"Save failed"},503);}
}