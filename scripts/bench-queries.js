// Oracle reference bench. Matched = rows matched on hidden-seed test data,
// not proven equivalence. sqlExecutionSpeedup excludes any generation latency
// (oracle has none). Slow side is median-of-3 here (no one-sample baseline).
import {ensureDatabases,openReadOnly} from '../src/db.js';import {QUERY_PACKS} from '../src/queries.js';import {baselineResult,verifyCandidate} from '../src/verify.js';import {timeSql,speedup} from '../src/timing.js';import {writeFileSync} from 'node:fs';
const {hidden}=ensureDatabases(process.env.DATA_DIR||'data');const db=openReadOnly(hidden.file||'data/hidden.db');const out=[];
for(const p of QUERY_PACKS){const b=baselineResult(db,p);const v=verifyCandidate(db,{sql:p.referenceSql,pack:p,baseline:b});const s=timeSql(db,p.slowSql,{runs:3,warmup:1});const f=v.status==='correct'?timeSql(db,v.sql):null;out.push({pack:p.id,heldOut:p.heldOut,rows:b.rowCount,status:v.status,matchedOnTestData:v.status==='correct',slowMs:s.medianMs,slowRuns:s.runs,singleSampleBaseline:false,refMs:f?.medianMs,sqlExecutionSpeedup:f?speedup(s.medianMs,f.medianMs):null,cv:s.cvPct});console.log(out.at(-1));}
writeFileSync('benchmark.json',JSON.stringify(out,null,2));
