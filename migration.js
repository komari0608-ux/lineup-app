// Read-only adapters for the two old formats. No source is deleted or marked in place.
(()=>{
'use strict';
const {validId,cleanState,check}=window.SkyLibrary;
const legacyDb='sky-sharks-library-v2';
const unclassified='unclassified';
const stable=x=>Array.isArray(x)?x.map(stable):x&&typeof x==='object'?
  Object.fromEntries(Object.keys(x).sort().filter(k=>x[k]!==undefined).map(k=>[k,stable(x[k])])):x;
async function hash(x){
  if(!crypto.subtle)throw new Error('移行はHTTPSまたはlocalhostで実行してください。');
  const bytes=new TextEncoder().encode(JSON.stringify(x));
  const digest=await crypto.subtle.digest('SHA-256',bytes);
  return Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
}
async function readV2(){
  if(indexedDB.databases&&!(await indexedDB.databases()).some(db=>db.name===legacyDb))return {};
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open(legacyDb);
    req.onupgradeneeded=()=>req.transaction.abort();
    req.onerror=()=>req.error.name==='AbortError'?resolve({}):reject(req.error);
    req.onsuccess=()=>{
      const db=req.result,tx=db.transaction(['items','meta']);
      const items=tx.objectStore('items').getAll(),owner=tx.objectStore('meta').get('owner');
      tx.oncomplete=()=>{db.close();resolve({records:items.result,owner:owner.result});};
      tx.onabort=()=>{db.close();reject(tx.error);};
    };
  });
}
async function convert(input,normalize){
  const rows=new Map(),records=input.records||[],entries=input.history||[];
  const orphan=new Map(),known=new Set();
  for(const r of records){
    if(rows.has(r.id))throw new Error('旧記録のIDが重複しています。移行前のバックアップを確認してください。');
    check(r.id,r.scope,r.value);
    rows.set(r.id,{id:r.id,scope:r.scope,value:structuredClone(r.value)});
    if(r.scope!=='directory')for(const plan of r.value.plans)known.add(r.id+'/'+plan.id);
  }
  let duplicate=0;
  for(const [i,raw] of entries.entries()){
    const original=raw.state||raw.snapshot||raw;
    const entry=normalize(raw);
    if(!entry)throw new Error('旧履歴 '+(i+1)+' 件目の内容を確認してください。');
    const saved=raw.updatedAt||raw.savedAt||raw.createdAt||'';
    const hashId=validId(raw.id)?await hash([raw.id,raw.updatedAt||raw.savedAt]):await hash([stable(raw),i]);
    const oldId='old-'+hashId,pid=validId(raw.id)?raw.id:oldId;
    const st=cleanState(entry.state);
    if(!original.game?.date)st.game.date='';
    const id=validId(original.matchId)?original.matchId:oldId;
    const scope=validId(original.seasonId)?original.seasonId:unclassified;
    if(known.has(oldId+'/'+pid)||known.has(id+'/'+pid)){
      const existing=(rows.get(oldId)||rows.get(id)).value.plans.find(p=>p.id===pid);
      const comparable=x=>{const s=cleanState(x);for(const k of ['seasonId','matchId','planStamp','currentSavedOrderId','currentSavedOrderKey'])delete s[k];return stable(s);};
      if(JSON.stringify(comparable(existing.state))===JSON.stringify(comparable(st))){duplicate++;continue;}
    }
    if(rows.has(id)&&(rows.get(id).scope!==scope||rows.get(id).value.plans.some(p=>p.id===pid))){
      // Preserve a divergent legacy snapshot without replacing the previously migrated plan.
      const alt='old-'+await hash(stable(raw));
      if(rows.has(alt)){duplicate++;continue;}
      orphan.set(alt,{raw,entry,scope,pid,saved});
      continue;
    }
    const group=rows.get(id)||{id,scope,value:{plans:[],game:st.game,updated:saved,created:saved,final:'',unclassified:id===oldId}};
    Object.assign(st,{seasonId:scope,matchId:id,currentSavedOrderId:pid,planStamp:oldId});
    group.value.plans.push({id:pid,state:st,stamp:oldId,updated:saved,name:st.planName||'想定1'});
    rows.set(id,group);known.add(id+'/'+pid);
  }
  for(const [id,{entry,scope,pid,saved}] of orphan){
    const state={...cleanState(entry.state),matchId:id,seasonId:scope,currentSavedOrderId:pid,planStamp:id};
    rows.set(id,{id,scope,value:{game:state.game,updated:saved,created:saved,final:'',conflict:true,unclassified:true,
      plans:[{id:pid,state,stamp:id,updated:saved,name:state.planName||'想定1'}]}});
  }
  const expected=records.reduce((n,r)=>n+(r.value.plans?.length||0),0)+entries.length-duplicate;
  const plans=[...rows.values()].reduce((n,r)=>n+(r.value.plans?.length||0),0);
  if(plans!==expected)throw new Error('移行前後のプラン数が合いません。');
  return {rows:[...rows.values()].sort((a,b)=>Number(b.scope==='directory')-Number(a.scope==='directory')),plans,duplicate};
}
async function migrate(lib,input,normalize,progress){
  if(!input||!Array.isArray(input.records||[])||!Array.isArray(input.history||[])||![1,2].includes(input.schemaVersion||1))throw new Error('未対応の移行形式です。');
  const owner=await lib.raw('owner','meta');
  if(input.owner&&owner&&input.owner!==owner)throw new Error('別アカウントの記録は取り込めません。');
  const key='before-'+await hash(stable(input));
  if(!await lib.raw(key,'meta'))await lib.meta(key,input);
  if(input.owner&&!owner)await lib.meta('owner',input.owner);
  const {rows,plans,duplicate}=await convert(input,normalize);
  const stat={key,plans,duplicate,created:0,skipped:0,conflict:0,unknown:0};
  const seasons=new Set(rows.filter(r=>r.scope==='directory').map(r=>r.id));
  for(const row of rows){
    if(row.scope!=='directory'&&!seasons.has(row.scope)&&!await lib.raw(row.scope)){
      const value={year:'0000',label:'未分類',division:'未分類',team:{},retired:[],players:[],unclassified:true};
      const placeholder={id:row.scope,scope:'directory',value};
      await lib.migrateOne(placeholder,'migrated-'+await hash(stable(placeholder)));
    }
    if(row.scope===unclassified||row.value.unclassified)stat.unknown++;
    const marker='migrated-'+await hash(stable(row));
    stat[await lib.migrateOne(row,marker)]++;
    await progress?.(stat,row);
  }
  if(stat.created+stat.skipped+stat.conflict!==rows.length)throw new Error('移行件数が一致しません。');
  await lib.meta('lastMigration',stat);
  lib.changed('','directory');lib.drain();
  return stat;
}
window.SkyMigration={migrate,readV2};
})();
