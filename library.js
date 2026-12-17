(function(){
'use strict';
// One atomic header per match. Each plan has its own body, cached on demand.
const hex=bytes=>Array.from(bytes,n=>n.toString(16).padStart(2,'0')).join('');
// The legacy LAN preview is not a secure context. Random local record IDs
// remain available there, but shared links still require Web Crypto.
const uid=()=>crypto.randomUUID?.()||hex(crypto.getRandomValues(new Uint8Array(16)));
const validId=id=>typeof id==='string' && /^[A-Za-z0-9_-]{1,100}$/.test(id);
const request=r=>new Promise((ok,fail)=>{r.onsuccess=()=>ok(r.result);r.onerror=()=>fail(r.error);});
const done=tx=>new Promise((ok,fail)=>{tx.oncomplete=ok;tx.onabort=()=>fail(tx.error || new Error('保存を中止しました'));});
const size=value=>new TextEncoder().encode(JSON.stringify(value)).length;
const canonicalName=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/[\s　]/g,'');
const seasonId=st=>st.seasonId || 'season-2026-C';
const cleanState=st=>{const copy=structuredClone(st);delete copy.newOrderBaseline;return copy;};
function check(id,scope,value){
  if(!safeId(id)||!safeId(scope)||!value) throw new Error('記録の形式か容量を確認してください。元の内容を保持しています。');
  if(scope==='directory'){
    if(!/^\d{4}$/.test(value.year)||typeof value.division!=='string'||!value.division.trim()||value.division.length>30||!Array.isArray(value.players)) throw new Error('年度・チームを確認してください');
    const roster=[...value.players,...(value.retired||[])];
    if(new Set(roster.map(p=>p.id)).size!==roster.length||roster.some(p=>!validId(p.id)||['__proto__','prototype','constructor'].includes(p.id)))throw new Error('登録選手を確認してください');
  }else if(!Array.isArray(value.plans)||!value.game||typeof value.updated!=='string'||
    (value.final&&!value.plans.some(p=>!p.deleted&&p.id===value.final))|| value.plans.some(p=>!validId(p.id)||!p.state?.game||!Array.isArray(p.state.players)||typeof p.name!=='string')||new Set(value.plans.map(p=>p.id)).size!==value.plans.length){
    throw new Error('試合の形式を確認してください');
  }
}

function same(a,b){
  if(a===b)return true;
  if(!a||!b||typeof a!=='object'||typeof b!=='object'||Array.isArray(a)!==Array.isArray(b))return false;
  const keys=Object.keys(a);
  return keys.length===Object.keys(b).length&&keys.every(k=>Object.hasOwn(b,k)&&same(a[k],b[k]));
}
const safeId=id=>validId(id)&&!['__proto__','prototype','constructor'].includes(id);
const stores=['cards','parts','conflicts','meta'];
async function open(){
  const req=indexedDB.open('sky-sharks-library-v3',1);
  req.onupgradeneeded=()=>{
    const db=req.result;
    const cards=db.createObjectStore('cards',{keyPath:'id'});
    cards.createIndex('scope','scope');
    cards.createIndex('dirty','dirty');
    db.createObjectStore('parts',{keyPath:['id','pid']});
    db.createObjectStore('conflicts',{keyPath:'key'});
    db.createObjectStore('meta');
  };
  return request(req);
}
function refs(card){
  const v=card.value;
  if(card.scope==='directory')return [{id:'roster',body:v.body}];
  return v.plans;
}
function validateCard(card){
  const {id,scope,value:v}=card;
  if(!safeId(id)||!safeId(scope)||!safeId(card.stamp)||!v||size(v)>160000||
    (scope==='directory'?(!v.year||!v.division):(!Array.isArray(v.plans)||!v.game||
      (v.final&&!v.plans.some(p=>p.id===v.final&&!p.deleted))))||
    refs(card).some(p=>!safeId(p.id)||!safeId(p.body))||
    new Set(refs(card).map(p=>p.id)).size!==refs(card).length)throw new Error('年度・試合の管理情報を確認してください。');
}
function splitRecord(record,previous,before,migrationStamp){
  const {id,scope,value:v,...meta}=record;
  check(id,scope,v);
  const parts=[],pending=new Set(previous?.dirtyParts||[]);
  function body(pid,value,old,token){
    if(token&&same(value,old))return token;
    if(size(value)>850000)throw new Error('1案または年度名簿が850,000バイトを超えています。入力内容は保持しています。');
    const stamp=migrationStamp||uid();
    parts.push({id,pid,stamp,value});pending.add(pid);
    return stamp;
  }
  let value;
  if(scope==='directory'){
    const {year,division,label,teamName,startDate,deleted,conflict,unclassified}=v;
    value={year,division,label,teamName,startDate,deleted,conflict,unclassified,
      body:body('roster',v,before,previous?.value.body)};
  }else{
    const old=new Map(before?.plans.map(p=>[p.id,p.state]));
    const tokens=new Map(previous?.value.plans.map(p=>[p.id,p.body]));
    value={...v,plans:v.plans.map(({state,...p})=>({...p,body:body(p.id,state,old.get(p.id),tokens.get(p.id))}))};
  }
  const card={...meta,id,scope,value,dirtyParts:[...pending]};
  validateCard(card);
  return {card,parts};
}
function write(tx,packed){
  tx.objectStore('cards').put(packed.card);
  for(const p of packed.parts)tx.objectStore('parts').put(p);
}
function assemble(card,rows){
  if(rows.some((p,i)=>!p||p.stamp!==refs(card)[i].body))throw Object.assign(new Error('詳細を取得できません。オンラインで試合を開き直してください。'),{code:'missing-body'});
  const value=card.scope==='directory'?rows[0].value:{...card.value,
    plans:card.value.plans.map(({body,...p},i)=>({...p,state:rows[i].value}))};
  check(card.id,card.scope,value);
  return {...card,value};
}
function readParts(tx,card){
  return Promise.all(refs(card).map(p=>request(tx.objectStore('parts').get([card.id,p.id]))));
}
function newRecord(id,scope,value){
  return {id,scope,value,stamp:uid(),revision:0,dirty:1};
}
// Leaving a season saves its draft. Another device may have just sent a
// registration edit for that season. Keep those changes independent, while
// treating the active/retired roster and team metadata as one atomic group.
function mergeDirectory(base,local,remote){
  if(!base)return null;
  const {draft:b,...old}=base,{draft:l,...left}=local,{draft:r,...right}=remote;
  const equal=(x,y)=>JSON.stringify(x)===JSON.stringify(y);
  const choose=(before,a,b)=>equal(a,b)||equal(before,b)?a:equal(before,a)?b:null;
  const roster=choose(old,left,right),draft=choose(b,l,r);
  if(!roster||draft===null)return null;
  return draft?{...roster,draft}:roster;
}
function transaction(db,stores,callback){
  const tx=db.transaction(stores,'readwrite');
  const finish=done(tx);
  return (async()=>{
    try{ const value=await callback(tx);await finish;return value; }
    catch(error){try{tx.abort();}catch{}await finish.catch(()=>{});throw error;}
  })();
}
class Library{
  constructor(onChange,onStatus){
    this.db=open();this.changed=onChange;this.status=onStatus;
    this.ahead=new Map();this.failedIds=new Set();this.session=0;this.watchers=[];this.inflight=new Set();this.retry=0;
    window.addEventListener('online',()=>this.retryNow());
    window.addEventListener('pageshow',()=>this.retryNow());
  }

  async raw(key,store='cards'){
    return request((await this.db).transaction(store).objectStore(store).get(key));
  }
  async get(key,store){
    if(store)return this.raw(key,store);
    const db=await this.db;
    for(let attempt=0;attempt<3;attempt++){
      const tx=db.transaction(['cards','parts']);
      const card=await request(tx.objectStore('cards').get(key));
      if(!card)return;
      validateCard(card);
      const rows=await readParts(tx,card);
      const missing=refs(card).filter((p,i)=>rows[i]?.stamp!==p.body);
      if(!missing.length||!this.cloud||!navigator.onLine||card.dirty)return assemble(card,rows);
      const session=this.session;
      const fresh=await this.cloud.parts(card.id,missing.map(p=>p.id));
      if(session!==this.session)throw new Error('同期先が変わりました。');
      if(fresh.some((p,i)=>p.stamp!==missing[i].body)){
        await this.accept([await this.cloud.header(card.id)],session);
        continue;
      }
      await transaction(db,['cards','parts'],async t=>{
        const current=await request(t.objectStore('cards').get(key));
        if(current?.stamp===card.stamp)for(const p of fresh)t.objectStore('parts').put(p);
      });
    }
    throw new Error('別の端末が更新中です。もう一度開いてください。');
  }
  async list(scope){
    const cards=await request((await this.db).transaction('cards').objectStore('cards').index('scope').getAll(scope));
    return cards.map(({id,scope,value,dirty,revision})=>({...value,id,scope,dirty,revision}));
  }
  syncLabel(c){
    if(!c.dirty)return '同期済み';
    if(this.failedIds.has(c.id))return '同期失敗・再試行中';
    if(this.inflight.has(c.id)&&navigator.onLine)return '同期中';
    return this.cloud?'未同期':'端末保存・未同期';
  }
  async meta(key,value){
    return transaction(await this.db,['meta'],tx=>request(tx.objectStore('meta').put(value,key)));
  }

  async edit(id,scope,change,seed=false,restore=false){
    await this.get(id); // Hydrate before starting a short, local-only transaction.
    const result=await transaction(await this.db,stores,async tx=>{
      const previous=await request(tx.objectStore('cards').get(id));
      if(previous&&previous.scope!==scope)throw new Error('年度の異なる記録です');
      if(previous?.value.deleted&&!restore)throw new Error('削除済みです。ごみ箱から復元してください。');
      if(scope!=='directory'&&(await request(tx.objectStore('cards').get(scope)))?.value.deleted)throw new Error('削除された年度です。');
      const before=previous&&assemble(previous,await readParts(tx,previous)).value;
      const value=change(before&&structuredClone(before),previous?.seed);
      if(!value)return null;
      if(scope!=='directory')value.created=before?.created||value.created||value.updated;
      const base=scope==='directory'&&previous?.revision?(previous.dirty?previous.base:before):undefined;
      const rec={...newRecord(id,scope,value),revision:previous?.revision||0,seed,base,
        restore:!value.deleted&&(restore||previous?.restore||false)};
      write(tx,splitRecord(rec,previous,before));return rec;
    });
    if(result){this.changed(id,scope);this.push(id);}
    return result;
  }
  async hold(scope,value){
    const id=uid();
    check(id,scope,value);
    await transaction(await this.db,['conflicts'],tx=>tx.objectStore('conflicts').put({key:uid(),id,scope,value}));
    this.changed(id,scope);
  }
  async conflicts(){return request((await this.db).transaction('conflicts').objectStore('conflicts').getAll());}
  async resolve(key,keep){
    const row=await this.raw(key,'conflicts');
    if(!row)return;
    const {scope,value}=row,id=uid();
    if(keep){
      value.conflict=true;delete value.deleted;
      if(scope==='directory'){
        value.division=value.division.slice(0,24)+'・競合';
        if(value.draft)Object.assign(value.draft,{seasonId:id,matchId:uid(),currentSavedOrderId:'',planStamp:''});
      }else{
        if((await this.raw(scope))?.value.deleted)throw new Error('先に年度を復元してください。');
        for(const p of value.plans)p.state.matchId=id;
      }
    }
    await transaction(await this.db,stores,async tx=>{
      if(!await request(tx.objectStore('conflicts').get(key)))return;
      if(keep)write(tx,splitRecord(newRecord(id,scope,value)));
      tx.objectStore('conflicts').delete(key);
    });
    this.changed(id,scope);this.drain();
  }
  async backup(omitted,attempt=0){
    if(!attempt&&this.cloud&&navigator.onLine){
      // A user-requested full backup is the only unscoped download.
      const session=this.session,remote=await this.cloud.allRecords();
      if(session!==this.session)throw new Error('同期先が変わりました。もう一度保存してください。');
      await this.accept(remote,session);
    }

    const db=await this.db;
    const cards=await request(db.transaction('cards').objectStore('cards').getAll());
    const records=[];
    for(let i=0;i<cards.length;i+=6){
      const group=await Promise.all(cards.slice(i,i+6).map(async c=>{
        try{return await this.get(c.id);}
        catch(error){
          if(!omitted||c.dirty||error.code!=='missing-body')throw error;
          omitted.push(c.id);return null;
        }
      }));
      for(const row of group)if(row){
        const {id,scope,value,stamp}=row;
        records.push({id,scope,value,stamp});
      }
    }
    const after=await request(db.transaction('cards').objectStore('cards').getAll());
    if(after.length!==cards.length||after.some((c,i)=>c.stamp!==cards[i].stamp)){
      if(attempt>=2)throw new Error('保存中に変更がありました。再度バックアップしてください。');
      if(omitted)omitted.length=0;
      return this.backup(omitted,attempt+1);
    }
    // A partial offline backup still needs the parent for each dirty child.
    const present=new Set(records.map(r=>r.id));
    for(const c of cards)if(c.scope==='directory'&&!present.has(c.id)&&records.some(r=>r.scope===c.id)){
      const {year,division,label,startDate,teamName,deleted}=c.value;
      records.push({id:c.id,scope:'directory',value:{year,division,label,startDate,teamName,deleted,
        team:{year,division,name:teamName||''},players:[],retired:[],partial:true}});
    }
    return records;
  }
  // A migration checkpoint and its record commit together. Never upsert over a newer edit.
  async migrateOne(row,marker){
    return transaction(await this.db,stores,async tx=>{
      const meta=tx.objectStore('meta'),cards=tx.objectStore('cards');
      if(await request(meta.get(marker)))return 'skipped';
      const {id,scope,value}=row;
      const old=await request(cards.get(id));
      // The migration marker hashes the whole canonical source row, including
      // the scope and ID. Both devices must agree on header AND body versions.
      const migrationStamp=/^migrated-[0-9a-f]{64}$/.test(marker)?marker:undefined;
      let result='created';
      if(old&&!old.seed){
        const prev=await readParts(tx,old);
        if(old.scope===scope&&((migrationStamp&&old.stamp===migrationStamp)||
          (prev.every((p,i)=>p?.stamp===refs(old)[i].body)&&same(assemble(old,prev).value,value))))result='skipped';
        else{
          tx.objectStore('conflicts').put({key:marker,id,scope,value});
          result='conflict';
        }
      }else{
        const rec=newRecord(id,scope,value);
        if(migrationStamp)rec.stamp=migrationStamp;
        write(tx,splitRecord(rec,null,null,migrationStamp));
        const saved=await request(cards.get(id));
        const copy=assemble(saved,await readParts(tx,saved)).value;
        if(!same(value,copy))throw new Error('移行検証に失敗しました。');
      }
      meta.put({id,scope,result},marker);
      return result;
    });
  }
  // Restores as copies to avoid overwriting newer plans, even after a second import.
  async restore(records,validate,conflicts=[]){
    const ids=new Map();
    for(const r of records){
      check(r.id,r.scope,r.value);
      if(ids.has(r.id))throw new Error('記録IDが重複しています');
      ids.set(r.id,uid());
      if(r.scope==='directory'){if(r.value.draft)validate(r.value.draft);}
      else for(const p of r.value.plans)validate(p.state);
    }
    const rows=records.map(r=>{
      const id=ids.get(r.id),scope=r.scope==='directory'?'directory':ids.get(r.scope);
      const value=structuredClone(r.value);
      if(scope==='directory'){
        value.division=value.division.slice(0,24)+'・復元';
        if(value.draft){value.draft.seasonId=id;value.draft.matchId=ids.get(value.draft.matchId)||uid();}
      }else for(const p of value.plans){p.state.seasonId=scope;p.state.matchId=id;}
      return {id,scope,value,stamp:uid(),revision:0,dirty:1};
    });
    await transaction(await this.db,stores,tx=>{
      for(const row of rows)write(tx,splitRecord(row));
      for(const {scope,value} of conflicts){
        const target=scope==='directory'?scope:ids.get(scope);
        check('copy',target,value);
        if(target==='directory'){if(value.draft)validate(value.draft);}
        else for(const p of value.plans){validate(p.state);p.state.seasonId=target;}
        tx.objectStore('conflicts').put({key:uid(),scope:target,value});
      }
    });
    this.changed('','directory');this.drain();
  }
  stop(){
    this.session++;clearTimeout(this.timer);this.watchers.splice(0).forEach(unsub=>unsub());
    this.cloud=null;this.inflight.clear();this.ahead.clear();this.failedIds.clear();
  }
  async connect(cloud,scope){
    if(this.cloud===cloud && this.scope===scope)return;
    this.stop();if(!cloud)return;
    const session=this.session;
    const owner=await this.get('owner','meta');
    if(owner && owner!==cloud.owner){this.status('別アカウントのため記録同期を停止');return;}
    if(!owner)await this.meta('owner',cloud.owner);
    if(session!==this.session)return;
    this.cloud=cloud;this.scope=scope;
    for(const part of ['directory',scope]){
      this.watchers.push(cloud.watch(part,records=>{
        if(session!==this.session)return;
        this.accept(records,session).catch(error=>this.fail(error,session));
      },error=>this.fail(error,session,true)));
    }
    this.drain();
  }
  async accept(records,session){
    if(!records.length)return;
    const changes=[];
    await transaction(await this.db,['cards'],async tx=>{
      for(const remote of records){
        if(session!==this.session)return;
        const prev=await request(tx.objectStore('cards').get(remote.id));
        if(prev?.revision>=remote.revision)continue;
        if(prev?.dirty){
          if((this.ahead.get(remote.id)?.revision||0)<remote.revision)this.ahead.set(remote.id,remote);
          continue;
        }
        validateCard(remote);tx.objectStore('cards').put({...remote,dirty:0});changes.push(remote);
      }
    });
    for(const scope of new Set(changes.map(c=>c.scope)))this.changed(changes.length===1?changes[0].id:'',scope);
  }
  fail(error,session,reconnect=false){
    if(session!==this.session)return;
    this.status('記録の同期失敗・再試行中');
    clearTimeout(this.timer);
    this.timer=setTimeout(()=>this.retryNow(reconnect),Math.min(60000,1000*2**Math.min(this.retry++,6)));
  }
  retryNow(reconnect=false){
    if(!this.cloud)return;
    if(reconnect){const cloud=this.cloud;this.stop();this.connect(cloud,this.scope).catch(()=>this.status('記録同期を確認'));}
    else this.drain();
  }
  async drain(){
    if(!this.cloud)return;
    try{
      const ids=await request((await this.db).transaction('cards').objectStore('cards').index('dirty').getAllKeys(1));
      for(let i=0;i<ids.length&&this.cloud;i+=4){
        await Promise.all(ids.slice(i,i+4).map(id=>this.push(id)));
        if(this.retry)break;
      }
      if(!ids.length && !this.inflight.size)this.status('');
    }catch(error){this.fail(error,this.session);}
  }

  async push(id){
    if(!this.cloud||this.inflight.has(id)||!navigator.onLine)return;
    const session=this.session;
    this.inflight.add(id);
    let more=false,copied=false;
    try{
      const db=await this.db,tx=db.transaction(['cards','parts']);
      const card=await request(tx.objectStore('cards').get(id));
      if(!card?.dirty||session!==this.session)return;
      const parts=await readParts(tx,card);
      const local=assemble(card,parts);
      this.status('記録を同期中');
      const result=await this.cloud.commit(card,parts.filter(p=>card.dirtyParts.includes(p.pid)));
      if(session!==this.session)return;
      let remoteRoster;
      if(result.conflict){
        validateCard(result.remote);
        if(card.scope==='directory'&&!card.seed&&!result.remote.value.deleted){
          const [p]=await this.cloud.parts(id,['roster']);
          if(p.stamp===result.remote.value.body)remoteRoster=p.value;
        }
      }
      if(session!==this.session)return;
      await transaction(db,stores,async tx=>{
        const cards=tx.objectStore('cards'),latest=await request(cards.get(id));
        if(!latest?.dirty||latest.revision!==local.revision)return;
        if(result.conflict){
          const remote=result.remote;
          if(!latest.seed){
            const snapshot=assemble(latest,await readParts(tx,latest));
            const merged=remoteRoster&&!snapshot.value.deleted&&mergeDirectory(latest.base,snapshot.value,remoteRoster);
            if(merged){
              write(tx,splitRecord({...snapshot,value:merged,base:remoteRoster,revision:remote.revision,stamp:uid()}));
              more=true;return;
            }
            tx.objectStore('conflicts').put({key:latest.stamp,id,scope:latest.scope,value:snapshot.value});
            copied=true;
          }
          cards.put({...remote,dirty:0});
        }else{
          more=latest.stamp!==local.stamp;
          const tokens=new Map(refs(card).map(p=>[p.id,p.body]));
          const dirtyParts=refs(latest).filter(p=>tokens.get(p.id)!==p.body).map(p=>p.id);
          const base=more&&local.scope==='directory'?local.value:undefined;
          cards.put({...latest,dirtyParts,revision:result.revision,dirty:more?1:0,seed:false,base,
            restore:more&&!!card.value.deleted&&!latest.value.deleted});
        }
      });
      const ahead=this.ahead.get(id);
      if(!more&&ahead){
        this.ahead.delete(id);
        await this.accept([ahead],session);
      }
      if(session!==this.session)return;
      this.failedIds.delete(id);
      this.changed(id,local.scope);
      if(copied)this.status('競合コピーを記録画面で確認してください');
      this.retry=0;
    }catch(error){
      if(session===this.session){this.failedIds.add(id);this.fail(error,session);this.changed(id,this.scope);}
      return;
    }
    finally{if(session===this.session)this.inflight.delete(id);}
    if(more)this.push(id);
    else if(!this.inflight.size&&!this.failedIds.size&&!copied)this.status('');
  }
}
window.SkyLibrary={Library,uid,validId,seasonId,cleanState,canonicalName,check,mergeDirectory};
})();
