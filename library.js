(function(){
'use strict';
// A match (all alternatives plus the adoption decision) is one atomic unit.
// IndexedDB stores its lightweight list entry separately from the snapshots.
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
function summary(rec){
  const {id,scope,value:v}=rec;
  if(scope==='directory') return {id,scope,year:v.year,division:v.division};
  const plans=v.plans.map(({id,name,deleted,stamp,updated})=>({id,name,deleted,stamp,updated}));
  return {id,scope,game:v.game,updated:v.updated,final:v.final,plans,conflict:v.conflict};
}
function check(id,scope,value){
  if(!validId(id)||!validId(scope)||!value || size(value)>740000) throw new Error('記録の形式か容量を確認してください。元の内容を保持しています。');
  if(scope==='directory'){
    if(!/^\d{4}$/.test(value.year)||typeof value.division!=='string'||!value.division.trim()||value.division.length>30||!Array.isArray(value.players)) throw new Error('年度・チームを確認してください');
    const roster=[...value.players,...(value.retired||[])];
    if(new Set(roster.map(p=>p.id)).size!==roster.length||roster.some(p=>!validId(p.id)||['__proto__','prototype','constructor'].includes(p.id)))throw new Error('登録選手を確認してください');
  }else if(!Array.isArray(value.plans)||!value.game || value.plans.some(p=>!validId(p.id)||!p.state?.game||!Array.isArray(p.state.players)||typeof p.name!=='string')||new Set(value.plans.map(p=>p.id)).size!==value.plans.length){
    throw new Error('試合の形式を確認してください');
  }
}
async function open(){
  const req=indexedDB.open('sky-sharks-library-v2',1);
  req.onupgradeneeded=()=>{
    const db=req.result;
    db.createObjectStore('items',{keyPath:'id'}).createIndex('dirty','dirty');
    db.createObjectStore('cards',{keyPath:'id'}).createIndex('scope','scope');
    db.createObjectStore('meta');
  };
  return request(req);
}
function put(tx,rec){
  check(rec.id,rec.scope,rec.value);
  tx.objectStore('items').put(rec);
  tx.objectStore('cards').put(summary(rec));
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
    this.session=0;this.watchers=[];this.inflight=new Set();this.retry=0;
    window.addEventListener('online',()=>this.retryNow());
    window.addEventListener('pageshow',()=>this.retryNow());
  }
  async get(key,store='items'){
    return request((await this.db).transaction(store).objectStore(store).get(key));
  }
  async list(scope){
    return request((await this.db).transaction('cards').objectStore('cards').index('scope').getAll(scope));
  }
  async meta(key,value){
    return transaction(await this.db,['meta'],tx=>request(tx.objectStore('meta').put(value,key)));
  }
  async edit(id,scope,change,seed=false){
    const result=await transaction(await this.db,['items','cards'],async tx=>{
      const previous=await request(tx.objectStore('items').get(id));
      if(previous && previous.scope!==scope)throw new Error('年度の異なる記録です');
      const base=scope==='directory'&&previous?.revision
        ? previous.dirty?previous.base:structuredClone(previous.value) : undefined;
      const value=change(previous?.value,previous?.seed);
      if(!value)return null;
      const rec={id,scope,value,revision:previous?.revision||0,stamp:uid(),dirty:1,seed,base};
      put(tx,rec);return rec;
    });
    if(result){this.changed(id,scope);this.push(id);}
    return result;
  }
  async importOld(entries,scope,marker){
    if(!entries?.length || await this.get(marker,'meta'))return;
    const rows=await Promise.all(entries.map(async entry=>{
      // Two disconnected legacy devices can hold different revisions of one ID.
      const data=new TextEncoder().encode(JSON.stringify([entry.id,entry.updatedAt||entry.savedAt]));
      const hash=crypto.subtle?hex(new Uint8Array(await crypto.subtle.digest('SHA-256',data))):uid();
      const id='old-'+hash,st=cleanState(entry.state),updated=entry.updatedAt||entry.savedAt;
      st.matchId=id;st.seasonId=scope;st.currentSavedOrderId=validId(entry.id)?entry.id:id;
      const plan={id:st.currentSavedOrderId,name:st.planName||'想定1',state:st,stamp:id,updated};
      return {id,scope,value:{plans:[plan],game:st.game,updated,final:''},stamp:id,dirty:1,revision:0};
    }));
    await transaction(await this.db,['items','cards','meta'],async tx=>{
      for(const row of rows){
        const prior=await request(tx.objectStore('items').get(row.id));
        if(!prior)put(tx,row);
      }
      tx.objectStore('meta').put(true,marker);
    });
    this.changed('',scope);this.drain();
  }
  async backup(){
    if(this.cloud && navigator.onLine){
      // A user-requested full backup is the only unscoped download.
      const session=this.session,remote=await this.cloud.allRecords();
      if(session!==this.session)throw new Error('同期先が変わりました。もう一度保存してください。');
      await this.accept(remote,session);
    }
    const records=await request((await this.db).transaction('items').objectStore('items').getAll());
    return records.map(({id,scope,value})=>({id,scope,value}));
  }
  // Restores as copies to avoid overwriting newer plans, even after a second import.
  async restore(records,validate){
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
    await transaction(await this.db,['items','cards'],tx=>rows.forEach(row=>put(tx,row)));
    this.changed('','directory');this.drain();
  }
  stop(){
    this.session++;clearTimeout(this.timer);this.watchers.splice(0).forEach(unsub=>unsub());
    this.cloud=null;this.inflight.clear();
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
    await transaction(await this.db,['items','cards'],async tx=>{
      for(const remote of records){
        if(session!==this.session)return;
        const prev=await request(tx.objectStore('items').get(remote.id));
        if(prev?.dirty || prev?.revision>=remote.revision)continue;
        put(tx,{...remote,dirty:0});changes.push(remote);
      }
    });
    for(const scope of new Set(changes.map(c=>c.scope)))this.changed(changes.length===1?changes[0].id:'',scope);
  }
  fail(error,session,reconnect=false){
    if(session!==this.session)return;
    this.status('記録の同期保留・再試行中');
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
      const ids=await request((await this.db).transaction('items').objectStore('items').index('dirty').getAllKeys(1));
      for(const id of ids)await this.push(id);
      if(!ids.length && !this.inflight.size)this.status('');
    }catch(error){this.fail(error,this.session);}
  }
  async push(id){
    if(!this.cloud||this.inflight.has(id))return;
    const session=this.session;
    this.inflight.add(id);
    let more=false,copied=false;
    try{
      const local=await this.get(id);
      if(!local?.dirty||session!==this.session)return;
      this.status('記録を同期中');
      const result=await this.cloud.commit(local);
      if(session!==this.session)return;
      await transaction(await this.db,['items','cards'],async tx=>{
        const latest=await request(tx.objectStore('items').get(id));
        if(!latest||!latest.dirty||latest.revision!==local.revision)return;
        if(result.conflict){
          // A never-edited starter roster has no user changes to preserve.
          if(latest.seed){put(tx,{...result.remote,dirty:0});return;}
          const merged=latest.scope==='directory'&&mergeDirectory(latest.base,latest.value,result.remote.value);
          if(merged){
            put(tx,{...latest,value:merged,base:result.remote.value,revision:result.remote.revision,stamp:uid()});
            more=true;return;
          }
          // Persist both sides. Do not publish the unresolved copy over its source.
          const copy={...latest,id:uid(),revision:0,dirty:1,stamp:uid(),base:undefined};
          copy.value.conflict=true;
          if(copy.scope==='directory'){
            copy.value.division=copy.value.division.slice(0,24)+'・競合';
            if(copy.value.draft)Object.assign(copy.value.draft,{seasonId:copy.id,matchId:uid(),currentSavedOrderId:'',currentSavedOrderKey:'',planStamp:'',newOrderBaseline:''});
          }
          else for(const p of copy.value.plans)p.state.matchId=copy.id;
          put(tx,copy);put(tx,{...result.remote,dirty:0});more=true;copied=true;
        }else{
          more=latest.stamp!==local.stamp;
          const base=more&&local.scope==='directory'?local.value:undefined;
          put(tx,{...latest,revision:result.revision,dirty:more?1:0,seed:false,base});
        }
      });
      if(result.conflict){this.changed(id,local.scope);if(copied)this.status('競合した記録を別に保存しました');}
      this.retry=0;
    }catch(error){this.fail(error,session);return;}
    finally{if(session===this.session)this.inflight.delete(id);}
    if(more)this.drain();
    else if(!this.inflight.size && !this.retry)this.status('');
  }
}
window.SkyLibrary={Library,uid,validId,seasonId,cleanState,canonicalName,check,mergeDirectory};
})();
