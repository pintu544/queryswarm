import {createServer} from 'node:http';import {readFile} from 'node:fs/promises';import {join,dirname} from 'node:path';import {fileURLToPath} from 'node:url';
import {ensureDatabases,openReadOnly,describeDatabase} from './db.js';import {VISIBLE_PACKS,publicPack} from './queries.js';import {runRace,runBaseline} from './race.js';
const root=join(dirname(fileURLToPath(import.meta.url)),'..');const data=process.env.DATA_DIR||join(root,'data');
const {hidden}=ensureDatabases(data);const db=openReadOnly(hidden.file||join(data,'hidden.db'));
let races=0;const MAX=Number(process.env.MAX_RACES||50);
const send=(res,c,o)=>{res.writeHead(c,{'Content-Type':'application/json'});res.end(JSON.stringify(o))};
createServer(async(req,res)=>{try{
 if(req.url==='/api/health')return send(res,200,{ok:true,db:describeDatabase(db),races});
 if(req.url==='/api/packs')return send(res,200,VISIBLE_PACKS.map(publicPack));
 if(req.url.startsWith('/api/race')||req.url.startsWith('/api/baseline')){if(races>=MAX)return send(res,429,{error:'race cap'});races++;
  const id=new URL(req.url,'http://x').searchParams.get('pack')||VISIBLE_PACKS[0].id;
  return send(res,200,await (req.url.startsWith('/api/baseline')?runBaseline({packId:id,hiddenDb:db}):runRace({packId:id,hiddenDb:db})));}
 const f=req.url==='/'?'index.html':req.url.slice(1);if(!/^[\w.-]+$/.test(f))return send(res,404,{});
 const body=await readFile(join(root,'public',f));res.writeHead(200,{'Content-Type':f.endsWith('.js')?'text/javascript':'text/html'});res.end(body);
}catch(e){send(res,500,{error:e.message})}}).listen(process.env.PORT||3000,()=>console.log('QuerySwarm on',process.env.PORT||3000));
