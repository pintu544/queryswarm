import {createHash} from 'node:crypto';
import {getPack,SCHEMA_HINT} from './queries.js';
import {baselineResult,verifyCandidate,extractSql} from './verify.js';
import {timeSql,speedup} from './timing.js';
export const RACERS=[
 {id:'glm-join',model:'accounts/fireworks/models/glm-5p3-flash',strategy:'Prefer JOIN/GROUP BY rewrites, preserve NULL semantics exactly.'},
 {id:'glm-cte',model:'accounts/fireworks/models/glm-5p3-flash',strategy:'Prefer CTE/window rewrites, preserve duplicates and ties exactly.'},
 {id:'deepseek-exists',model:'accounts/fireworks/models/deepseek-v4p1-flash',strategy:'Prefer EXISTS/range predicates over NOT IN/functions.'},
 {id:'deepseek-minimal',model:'accounts/fireworks/models/deepseek-v4p1-flash',strategy:'Minimal edit, smallest change that removes the slow pattern.'}];
export async function callModel(racer,pack,{fetchImpl=fetch,apiKey=process.env.FIREWORKS_API_KEY}={}){
 if(!apiKey) throw new Error('FIREWORKS_API_KEY not set');
 const t0=performance.now();
 const r=await fetchImpl('https://api.fireworks.ai/inference/v1/chat/completions',{method:'POST',headers:{Authorization:`Bearer ${apiKey}`,'Content-Type':'application/json'},signal:AbortSignal.timeout(30000),body:JSON.stringify({model:racer.model,temperature:0.2,max_tokens:4000,reasoning_effort:'low',messages:[{role:'system',content:'Return ONLY one SQLite SELECT/WITH query, no markdown, no explanation. Preserve exact rows incl NULLs duplicates ties order/limit. No indexes DDL.'},{role:'user',content:`${SCHEMA_HINT}\nStrategy: ${racer.strategy}\nRewrite faster, identical rows:\n${pack.slowSql}`}]})});
 const j=await r.json().catch(()=>({}));
 if(!r.ok) throw new Error(`Fireworks ${r.status}: ${j.error?.message||'error'}`);
 return {sql:extractSql(j.choices?.[0]?.message?.content||''),latencyMs:Math.round(performance.now()-t0),usage:j.usage||null,servedModel:j.model||racer.model};
}
const packCache=new Map();
function packBaseline(hiddenDb,pack){
 const hit=packCache.get(pack.id); if(hit) return hit;
 const t0=performance.now(); const base=baselineResult(hiddenDb,pack);
 const firstMs=Math.round((performance.now()-t0)*1000)/1000;
 // Very slow packs: one honest sample instead of re-running for minutes.
 const slowTiming=firstMs>2000
  ? {medianMs:firstMs,meanMs:firstMs,minMs:firstMs,maxMs:firstMs,cvPct:0,runs:1,warmup:0,reps:1,rowCount:base.rowCount,samplesMs:[firstMs],method:'single baseline execution (pack too slow to re-time)'}
  : timeSql(hiddenDb,pack.slowSql,{runs:3,warmup:1});
 const entry={base,slowTiming}; packCache.set(pack.id,entry); return entry;
}
export async function runRace({packId,hiddenDb,racers=RACERS,call=callModel}){
 const pack=getPack(packId); if(!pack) throw new Error('unknown pack');
 const {base,slowTiming}=packBaseline(hiddenDb,pack);
 const results=await Promise.all(racers.map(async racer=>{
  try{const out=await call(racer,pack);const v=verifyCandidate(hiddenDb,{sql:out.sql,pack,baseline:base});
   const timing=v.status==='correct'?timeSql(hiddenDb,v.sql):null;
   return {racer:racer.id,model:racer.model,servedModel:out.servedModel,strategy:racer.strategy,latencyMs:out.latencyMs,usage:out.usage,...v,timing,speedup:timing?speedup(slowTiming.medianMs,timing.medianMs):null};}
  catch(e){return {racer:racer.id,model:racer.model,status:'error',reason:e.message};}
 }));
 const correct=results.filter(r=>r.status==='correct').sort((a,b)=>a.timing.medianMs-b.timing.medianMs);
 const receipt={pack:pack.id,heldOut:pack.heldOut,rows:base.rowCount,baselineFingerprint:base.fingerprint,slowTiming,explainBefore:base.explain,winner:(correct[0]&&correct[0].speedup>1)?correct[0].racer:null,results,hash:createHash('sha256').update(JSON.stringify(results.map(r=>[r.racer,r.status,r.sql]))).digest('hex'),at:new Date().toISOString()};
 return receipt;
}
export async function runBaseline(opts){return runRace({...opts,racers:[RACERS[0]]});}
