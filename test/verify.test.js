import test from 'node:test';import assert from 'node:assert';
import {ensureDatabases,openReadOnly} from '../src/db.js';import {QUERY_PACKS} from '../src/queries.js';import {baselineResult,verifyCandidate,guardSql} from '../src/verify.js';import {mkdtempSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
const dir=mkdtempSync(join(tmpdir(),'qs-'));const {hidden}=ensureDatabases(dir,{scale:0.05});const db=openReadOnly(hidden.file||join(dir,'hidden.db'));
test('12 packs 4 held out, references correct',()=>{assert.equal(QUERY_PACKS.length,12);assert.equal(QUERY_PACKS.filter(p=>p.heldOut).length,4);
 for(const p of QUERY_PACKS){const b=baselineResult(db,p);assert.equal(verifyCandidate(db,{sql:p.referenceSql,pack:p,baseline:b}).status,'correct',p.id);}});
test('planted wrong rejected',()=>{const p=QUERY_PACKS[0];const b=baselineResult(db,p);
 assert.equal(verifyCandidate(db,{sql:'SELECT 1 AS id',pack:p,baseline:b}).status,'wrong_rows');
 assert.throws(()=>guardSql('DELETE FROM orders'));assert.throws(()=>guardSql('SELECT 1; SELECT 2'));});
