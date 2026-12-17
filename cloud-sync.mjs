// The editor remains usable without Firebase or a network connection.
export const MAX_WORKSPACE_BYTES = 850000;

export function canonical(value){
  if(Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if(value && typeof value === 'object') return `{${Object.keys(value).sort().filter(k => value[k] !== undefined).map(k => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  return JSON.stringify(value);
}

export function validateWorkspace(value){
  const object = item => item && typeof item === 'object' && !Array.isArray(item);
  const safeKeys = item => !item || typeof item !== 'object' || Object.keys(item).every(key => !['__proto__','prototype','constructor'].includes(key) && safeKeys(item[key]));
  const validState = st => {
    if(!object(st) || !object(st.game) || !Array.isArray(st.players) || st.players.length > 100 || (!st.players.length && !st.seasonId)) return false;
    for(const key of ['seasonId','matchId'])if(st[key]!==undefined && !/^[a-zA-Z0-9_-]{1,100}$/.test(st[key]))return false;
    if(st.batCount!==undefined && (!Number.isInteger(st.batCount)||st.batCount<1||st.batCount>100))return false;
    if(st.planName!==undefined && (typeof st.planName!=='string'||st.planName.length>150))return false;
    if(!Array.isArray(st.battingOrder) || st.battingOrder.length > 100) return false;
    if(!['all','nine'].includes(st.battingMode) || !Number.isFinite(Number(st.game.innings)) || Number(st.game.innings) < 1 || Number(st.game.innings) > 9) return false;
    const ids = new Set();
    for(const player of st.players){
      if(!object(player) || typeof player.id !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(player.id) || ['__proto__','constructor','prototype'].includes(player.id) || ids.has(player.id)) return false;
      ids.add(player.id);
      for(const key of ['nickname','fullName','number','color']) if(player[key] !== undefined && (typeof player[key] !== 'string' || player[key].length > 200)) return false;
    }
    if(st.battingOrder.some(id => !ids.has(id))) return false;
    if(st.selectedInning !== undefined && (!Number.isInteger(st.selectedInning) || st.selectedInning < 0 || st.selectedInning > 9)) return false;
    if(st.inningCheckpoints !== undefined && (!Array.isArray(st.inningCheckpoints) || st.inningCheckpoints.some(i => !Number.isInteger(i) || i < 2 || i > 9))) return false;
    for(const key of ['startPositions','defenseChanges','lineupByInning','attendanceByPlayerId']) if(st[key] !== undefined && !object(st[key])) return false;
    if(Object.entries(st.lineupByInning || {}).some(([key,line]) => !/^[1-9]$/.test(key) || !Array.isArray(line) || line.length > 100 || line.some(id => !ids.has(id)))) return false;
    const positions = new Set(['1','2','3','4','5','6','7','8','9','DH','B']);
    if(Object.entries(st.startPositions || {}).some(([id,pos]) => !ids.has(id) || !positions.has(pos))) return false;
    if(Object.entries(st.defenseChanges || {}).some(([id,changes]) => !ids.has(id) || !object(changes) || Object.entries(changes).some(([inning,pos]) => !/^[1-9]$/.test(inning) || !positions.has(pos)))) return false;
    if(st.settings !== undefined && !object(st.settings)) return false;
    for(const key of ['date','place','start','format','opponent','tournament','gameNumber']) if(st.game[key] !== undefined && (typeof st.game[key] !== 'string' || st.game[key].length > 1000)) return false;
    return true;
  };
  if(!object(value) || !safeKeys(value) || value.schema !== 1 || !validState(value.state) || !Array.isArray(value.history) || new Set(value.history.map(entry => entry?.id)).size !== value.history.length || value.history.some(entry => !object(entry) || typeof entry.id !== 'string' || !validState(entry.state))) throw new Error('選手・オーダーのバックアップ形式を確認してください。');
  if(new TextEncoder().encode(canonical(value)).byteLength > MAX_WORKSPACE_BYTES) throw new Error('作成中のデータが850,000バイトを超えています。端末の内容を確認してください。');
  return value;
}

// Merge against the last acknowledged cloud version, never against timestamps
// from two devices. Merge full inning states, then validate the complete plan
// atomically so two players cannot occupy one position or batting slot.
const PLAN_KEYS = ['battingMode','batCount','battingOrder','startPositions','defenseChanges','lineupByInning','attendanceByPlayerId','inningCheckpoints','currentSavedOrderId','currentSavedOrderKey'];
const equal = (a,b) => canonical(a) === canonical(b);
const object = value => value && typeof value === 'object' && !Array.isArray(value);

export function mergeWorkspaces(base, local, remote){
  const conflicts = [];
  // Never merge an edit to the previous game into a newly selected game or season.
  const identity=p=>[p.state.seasonId,p.state.matchId,p.state.currentSavedOrderId];
  const switched=[local,remote].some(p=>!equal(identity(p),identity(base)));
  if(switched && !equal(local,remote) && !equal(local,base) && !equal(remote,base)){
    const content=p=>({...p,state:{...p.state,selectedInning:0}});
    if(equal(content(local),content(base)))return {payload:remote,conflicts};
    if(equal(content(remote),content(base)))return {payload:local,conflicts};
    return {payload:local,conflicts:['state.matchId']};
  }
  function merge(b,l,r,path){
    if(equal(l,r) || equal(r,b)) return l;
    if(equal(l,b)) return r;
    // The shared viewing cursor has no historical data to lose. The committed
    // server cursor wins a simultaneous navigation; later navigation still syncs.
    if(path === 'state.selectedInning') return r;
    if((path === 'state.players' || path === 'history') && [b,l,r].every(Array.isArray)){
      const maps = [b,l,r].map(items => new Map(items.map(item => [item.id,item])));
      if(maps.some((map,i) => map.size !== [b,l,r][i].length)){ conflicts.push(path); return l; }
      const ids = [...new Set([...r.map(item => item.id),...l.map(item => item.id)])];
      return ids.map(id => merge(...maps.map(map => map.get(id)),`${path}.${id}`)).filter(item => item !== undefined);
    }
    if([b,l,r].every(object) && !/^history\.[^.]+$/.test(path)){
      const result = {};
      for(const key of new Set([...Object.keys(b),...Object.keys(l),...Object.keys(r)])){
        const value = merge(b[key],l[key],r[key],path ? `${path}.${key}` : key);
        if(value !== undefined) result[key] = value;
      }
      return result;
    }
    conflicts.push(path);
    return l;
  }
  const split = payload => {
    const copy = JSON.parse(JSON.stringify(payload));
    const plan = Object.fromEntries(PLAN_KEYS.map(key => [key,copy.state[key]]));
    plan.dhEnabled = copy.state.settings?.dhEnabled;
    plan.innings = copy.state.game.innings;
    PLAN_KEYS.forEach(key => delete copy.state[key]);
    if(copy.state.settings) delete copy.state.settings.dhEnabled;
    delete copy.state.game.innings;
    return { copy,plan };
  };
  const parts = [base,local,remote].map(split);
  const plans = parts.map(part => part.plan);
  let plan;
  if(equal(plans[1],plans[2]) || equal(plans[0],plans[2])) plan = plans[1];
  else if(equal(plans[0],plans[1])) plan = plans[2];
  else {
    const structural = ['battingMode','batCount','battingOrder','attendanceByPlayerId','dhEnabled','innings','currentSavedOrderId','currentSavedOrderKey'];
    if(structural.some(key => !equal(plans[0][key],plans[1][key]) || !equal(plans[0][key],plans[2][key]))){
      conflicts.push('state.lineupPlan'); plan = plans[1];
    }else{
      plan = JSON.parse(JSON.stringify(plans[0]));
      plan.startPositions = {}; plan.defenseChanges = {}; plan.lineupByInning = {};
      plan.inningCheckpoints = [...new Set(plans.flatMap(p => p.inningCheckpoints || []))].sort((a,b) => a-b);
      let previous;
      for(let inning=1; inning<=9; inning++){
        const snapshots = plans.map(p => {
          const positions = { ...p.startPositions };
          for(const [id,changes] of Object.entries(p.defenseChanges || {})){
            for(let i=2; i<=inning; i++) if(changes[i]) positions[id] = changes[i];
          }
          let lineup = p.battingOrder;
          if(p.battingMode === 'nine'){
            lineup = p.battingOrder.slice(0,p.batCount || (p.dhEnabled ? 10 : 9));
            for(let i=1; i<=inning; i++) if(p.lineupByInning?.[i]) lineup = p.lineupByInning[i];
          }
          return { positions,lineup };
        });
        const positions = merge(...snapshots.map(s => s.positions),`state.inning.${inning}.positions`);
        const lines = snapshots.map(s => s.lineup);
        const lineup = lines[0].map((_,slot) => merge(...lines.map(line => line[slot]),`state.inning.${inning}.slot.${slot+1}`));
        const field = Object.values(positions).filter(pos => pos !== 'B');
        const invalid = new Set(lineup).size !== lineup.length || new Set(field).size !== field.length ||
          (!plan.dhEnabled && field.includes('DH')) ||
          (plan.battingMode === 'nine' && Object.entries(positions).some(([id,pos]) => !lineup.includes(id) && pos!=='B'));
        if(invalid) conflicts.push(`state.inning.${inning}`);
        if(plan.battingMode === 'nine') plan.lineupByInning[inning] = lineup;
        if(inning === 1) plan.startPositions = positions;
        else for(const [id,pos] of Object.entries(positions)){
          if(pos !== previous[id]){ plan.defenseChanges[id] ||= {}; plan.defenseChanges[id][inning] = pos; }
        }
        previous = positions;
      }
    }
  }
  const merged = merge(...parts.map(part => part.copy),'');
  PLAN_KEYS.forEach(key => { if(plan[key] !== undefined) merged.state[key] = plan[key]; });
  merged.state.settings ||= {};
  if(plan.dhEnabled !== undefined) merged.state.settings.dhEnabled = plan.dhEnabled;
  merged.state.game.innings = plan.innings;
  merged.state.selectedInning = Math.min(merged.state.selectedInning || 0,plan.innings);
  try{ validateWorkspace(merged); }catch{ conflicts.push('workspace'); }
  return { payload:merged, conflicts };
}

export class WorkspaceSync {
  constructor(options){
    this.o = options;
    this.uid = null;
    this.remote = null;
    this.ready = false;
    this.conflict = false;
    this.timer = null;
    this.flight = null;
    this.session = 0;
    this.retryTimer = null;
    this.deferTimer = null;
    this.deferred = null;
    this.failures = 0;
    this.meta = options.readMeta() || {};
    this.status = 'local';
  }
  data(){ return canonical(validateWorkspace(this.o.getPayload())); }
  emit(status, detail = ''){
    this.status = status;
    this.o.onStatus({ status, detail, uid:this.uid, conflict:this.conflict, remote:this.remote, conflicts:this.conflictPaths || [] });
  }
  persist(){ this.o.writeMeta(this.meta); }
  acceptBase(remote){
    this.meta = { owner:this.uid, revision:remote?.revision || 0, baseData:remote?.payload || null };
    this.persist();
  }
  async connect(uid){
    this.disconnect(false);
    this.uid = uid;
    const session = this.session;
    this.emit('connecting');
    this.unsubscribe = this.o.adapter.watch(uid, remote => {
      if(session !== this.session) return;
      try{ this.receive(remote); }catch(error){ this.emit('error', error.message); }
    }, error => {
      if(session !== this.session) return;
      this.ready = false;
      this.emit(this.o.online() ? 'error' : 'offline', error.message || '共有先に接続できません。');
      this.scheduleRetry(true,error);
    });
  }
  disconnect(notify = true){
    this.session++;
    this.unsubscribe?.();
    this.unsubscribe = null;
    clearTimeout(this.timer);
    clearTimeout(this.retryTimer);
    clearTimeout(this.deferTimer);
    this.retryTimer = this.deferTimer = null;
    this.deferred = null;
    this.timer = null;
    this.uid = null;
    this.ready = false;
    this.conflict = false;
    this.conflictPaths = [];
    this.remote = null;
    this.flight = null;
    if(notify) this.emit('local');
  }
  receive(remote){
    if(!this.uid) return;
    if(remote){
      if(!Number.isInteger(remote.revision) || remote.revision < 1 || typeof remote.payload !== 'string') throw new Error('共有データの形式を確認できません。端末の内容を保持しました。');
      validateWorkspace(JSON.parse(remote.payload));
    }
    if(this.remote && remote && remote.revision < this.remote.revision) return;
    this.deferred = null;
    clearTimeout(this.deferTimer);
    this.remote = remote;
    this.ready = true;
    const data = this.data();
    if(this.meta.owner && this.meta.owner !== this.uid){
      this.conflict = true; this.emit('account'); return;
    }
    // Snapshot notification can arrive before the commit promise resolves.
    if(remote && this.flight?.data === remote.payload){
      this.acceptBase(remote);
      this.conflict = false;
      this.emit(data === remote.payload ? 'synced' : 'pending');
      return;
    }
    if(remote?.payload === data){
      this.acceptBase(remote); this.conflict = false; this.emit('synced'); return;
    }
    if(!remote){
      // A disappeared cloud workspace must never be silently recreated.
      if(this.meta.owner === this.uid && this.meta.revision > 0){ this.conflict = true; this.emit('conflict'); return; }
      this.acceptBase(null); this.queue(); return;
    }
    if(this.meta.owner === this.uid && remote.payload === this.meta.baseData){
      this.conflict = false;
      this.queue(); return;
    }
    // Keep IME, focused form controls and an in-progress two-tap action intact.
    if(this.flight || this.o.canApply?.() === false){
      this.deferred = { remote };
      clearTimeout(this.deferTimer);
      this.deferTimer = setTimeout(() => this.resume(),this.o.deferDelay ?? 150);
      this.emit('pending'); return;
    }
    this.deferred = null;
    clearTimeout(this.deferTimer);
    const changed = this.meta.owner === this.uid && this.meta.baseData ? data !== this.meta.baseData : this.o.hasLocalData();
    let next = JSON.parse(remote.payload);
    if(changed){
      if(!this.meta.baseData || this.meta.owner !== this.uid){ this.conflict = true; this.emit('conflict'); return; }
      const merged = mergeWorkspaces(JSON.parse(this.meta.baseData),JSON.parse(data),next);
      this.conflictPaths = merged.conflicts;
      if(merged.conflicts.length){ this.conflict = true; this.emit('conflict'); return; }
      next = merged.payload;
    }
    if(!equal(next,JSON.parse(data))) this.o.applyPayload(next);
    this.acceptBase(remote);
    this.conflict = false;
    this.failures = 0;
    this.queue();
  }
  resume(){
    if(this.deferred){
      const pending = this.deferred;
      this.deferred = null;
      try{ this.receive(pending.remote); }catch(error){ this.emit('error',error.message); }
    }else this.queue();
  }
  scheduleRetry(reconnect, error = {}){
    if(!this.uid || /permission-denied|unauthenticated|invalid-argument|failed-precondition|not-found/.test(error.code || '')) return;
    clearTimeout(this.retryTimer);
    const session = this.session;
    const delay = Math.min(this.o.retryMax ?? 30000,(this.o.retryDelay ?? 1000)*2**Math.min(this.failures++,5));
    this.retryTimer = setTimeout(() => {
      if(session !== this.session) return;
      if(!this.o.online()){ this.scheduleRetry(reconnect); return; }
      if(reconnect) this.connect(this.uid); else this.queue();
    },delay);
  }
  reconnect(){
    if(!this.uid) return;
    if(!this.ready || this.status === 'error' || this.status === 'offline') this.connect(this.uid);
    else this.resume();
  }
  changed(){
    this.o.markLocalData();
    if(this.conflict){ this.emit(this.status === 'account' ? 'account' : 'conflict'); return; }
    this.queue();
  }
  queue(){
    clearTimeout(this.timer);
    if(!this.uid || !this.ready || this.conflict || this.deferred) return;
    if(this.data() === this.meta.baseData){ this.emit('synced'); return; }
    if(!this.o.online()){ this.emit('offline'); return; }
    this.emit('pending');
    this.timer = setTimeout(() => this.flush(), this.o.delay ?? 250);
  }
  async flush(){
    clearTimeout(this.timer);
    if(!this.uid || !this.ready || this.conflict || this.flight || this.deferred) return;
    if(!this.o.online()){ this.emit('offline'); return; }
    let data;
    try{ data = this.data(); }catch(error){ this.emit('error', error.message); return; }
    if(data === this.meta.baseData){ this.emit('synced'); return; }
    const session = this.session;
    const expected = this.meta.revision || 0;
    this.flight = { data };
    this.emit('saving');
    try{
      const result = await this.o.adapter.commit(this.uid, expected, data);
      if(session !== this.session) return;
      this.flight = null;
      if(!result.ok){ this.receive(result.remote); return; }
      // Do not replace a newer snapshot received while this write was pending.
      if(!this.remote || result.remote.revision >= this.remote.revision) this.remote = result.remote;
      if(result.remote.revision > (this.meta.revision || 0)) this.acceptBase(result.remote);
      this.failures = 0;
      this.resume();
    }catch(error){
      if(session !== this.session) return;
      this.flight = null;
      this.emit(this.o.online() ? 'error' : 'offline', error.message || '共有先に保存できません。端末には保存されています。');
      this.scheduleRetry(false,error);
    }
  }
  async useRemote(){
    if(!this.ready || !this.uid || !this.conflict) return;
    this.o.backup(this.o.getPayload(), '切替前の端末データ');
    this.o.applyPayload(this.remote ? JSON.parse(this.remote.payload) : this.o.emptyPayload());
    this.acceptBase(this.remote);
    this.conflict = false;
    this.queue();
  }
  async useLocal(){
    if(!this.ready || !this.uid || !this.conflict) return;
    this.o.backup(this.o.getPayload(), '共有前の端末データ');
    if(this.remote) this.o.backup(JSON.parse(this.remote.payload), '切替前の共有データ');
    this.acceptBase(this.remote);
    this.conflict = false;
    await this.flush();
  }
}

function friendlyError(error){
  const code = String(error?.code || '');
  if(code.includes('popup-closed-by-user') || code.includes('cancelled-popup-request')) return 'ログインをキャンセルしました。端末保存を続けられます。';
  if(code.includes('popup-blocked')) return 'ログイン画面がブロックされました。ブラウザーでポップアップを許可し、もう一度お試しください。';
  if(code.includes('unauthorized-domain')) return 'このURLのログイン許可が未設定です。正式公開URLでお試しください。';
  if(/operation-not-allowed|configuration-not-found/.test(code)) return 'データ共有の初期設定が必要です。端末保存はそのまま使えます。';
  if(/permission-denied|failed-precondition|not-found/.test(code)) return '共有先のデータベース・アクセス設定を確認する必要があります。端末の内容は保持しています。';
  if(/network-request-failed|unavailable/.test(code)) return '通信できません。端末に保存し、接続後に同期を再試行できます。';
  return '共有先に接続できません。端末の内容は保持しています。時間をおいて再試行してください。';
}

export async function firebaseClient(){
  const firebaseVersion = '13.5.1';
  const base = `https://www.gstatic.com/firebasejs/${firebaseVersion}`;
  const [appSdk, authSdk, dbSdk] = await Promise.all([
    import(`${base}/firebase-app.js`), import(`${base}/firebase-auth.js`), import(`${base}/firebase-firestore.js`)
  ]);
  const response = await fetch('/__/firebase/init.json', { cache:'no-store' });
  if(!response.ok) throw new Error('正式公開URLでデータ共有を設定してください。');
  const config = await response.json();
  if(config.projectId !== 'lineup-app-b4f4e' || !config.apiKey) throw new Error('データ共有の初期設定が必要です。');
  const app = appSdk.getApps().find(app => app.name === 'lineup-workspace') || appSdk.initializeApp(config, 'lineup-workspace');
  const auth = authSdk.getAuth(app);
  auth.languageCode = 'ja';
  await authSdk.setPersistence(auth, authSdk.browserLocalPersistence);
  const db = dbSdk.getFirestore(app);
  return {db,dbSdk,auth,authSdk};
}

// Owner-only headers with independently versioned plan bodies. Listeners
// cover the directory and the selected season, never the entire collection.
export function catalogAdapter(db,sdk,owner){
  const records=sdk.collection(db,'lineupUsers',owner,'v3Cards');
  const metrics={headers:0,parts:0,commits:0,last:null};
  const bytes=text=>new TextEncoder().encode(text).length;
  const unpack=s=>{const {schemaVersion,scope,revision,stamp,payload,deleted}=s.data();
    const value=JSON.parse(payload);
    if(schemaVersion!==3||!!value.deleted!==deleted)throw new Error('試合の形式を確認してください');
    metrics.headers++;
    return {id:s.id,scope,revision,stamp,value};};
  return {
    owner,metrics,
    async header(id){return unpack(await sdk.getDocFromServer(sdk.doc(records,id)));},
    async parts(id,ids){
      return Promise.all(ids.map(async pid=>{
        const data=(await sdk.getDocFromServer(sdk.doc(records,id,'parts',pid))).data();
        if(data?.schemaVersion!==3)throw new Error('試合詳細の形式を確認してください');
        metrics.parts++;
        return {id,pid,stamp:data.stamp,value:JSON.parse(data.payload)};
      }));
    },
    // Only used on an owner-initiated migration.
    async legacy(){
      const snapshot=await sdk.getDocsFromServer(sdk.collection(db,'lineupUsers',owner,'v2Records'));
      return snapshot.docs.map(d=>({id:d.id,scope:d.data().scope,value:JSON.parse(d.data().payload)}));
    },
    watch(scope,next,fail){
      return sdk.onSnapshot(sdk.query(records,sdk.where('scope','==',scope)),{includeMetadataChanges:true},snap=>{
        try{
          const rows=snap.docChanges({includeMetadataChanges:true}).filter(c=>c.type!=='removed'&&!c.doc.metadata.hasPendingWrites).map(c=>unpack(c.doc));
          next(rows);
        }catch(error){fail(error);}
      },fail);
    },
    commit(record,parts){
      const ref=sdk.doc(records,record.id);
      return sdk.runTransaction(db,async tx=>{
        const snap=await tx.get(ref),remote=snap.exists()?unpack(snap):null;
        if(remote?.stamp===record.stamp)return {revision:remote.revision};
        if((remote?.revision||0)!==record.revision){
          if(!remote)throw new Error('共有先の記録を確認してください');
          return {conflict:true,remote};
        }
        const revision=record.revision+1;
        if(remote && (record.scope!==remote.scope||(remote.value.deleted&&!record.restore)))return {conflict:true,remote};
        const common={schemaVersion:3,revision,updatedAt:sdk.serverTimestamp()};
        const payload=JSON.stringify(record.value);
        let total=bytes(payload);
        tx.set(ref,{...common,scope:record.scope,stamp:record.stamp,payload,deleted:!!record.value.deleted,restore:!!remote?.value.deleted&&!!record.restore});
        for(const part of parts){
          const body=JSON.stringify(part.value);
          total+=bytes(body);
          tx.set(sdk.doc(ref,'parts',part.pid),{...common,stamp:part.stamp,payload:body});
        }
        return {revision,stats:{id:record.id,parts:parts.length,bytes:total}};
      }).then(result=>{
        if(result.stats){metrics.commits++;metrics.last=result.stats;}
        return result;
      }).catch(async error=>{
        // The rules can reject a stale write before the transaction retry. Only
        // a separately authorized server read of a newer revision proves a race.
        if(!['aborted','permission-denied'].includes(error.code))throw error;
        const latest=await sdk.getDocFromServer(ref);
        if(!latest.exists()||latest.data().revision<=record.revision)throw error;
        const remote=unpack(latest);
        if(remote.stamp===record.stamp)return {revision:remote.revision};
        return {conflict:true,remote};
      });
    },
    async allRecords(){
      const snapshot=await sdk.getDocsFromServer(records);
      return snapshot.docs.map(unpack);
    },
    async links(){
      const result=await sdk.getDocsFromServer(sdk.collection(db,'lineupUsers',owner,'issuedLinks'));
      return result.docs.map(s=>({id:s.id,label:s.data().label,owner}));
    },
    async publish(id,cipher,label){
      const batch=sdk.writeBatch(db);
      batch.set(sdk.doc(db,'coachLinks',id),{cipher,owner,createdAt:sdk.serverTimestamp()});
      batch.set(sdk.doc(db,'lineupUsers',owner,'issuedLinks',id),{label:label.slice(0,250),createdAt:sdk.serverTimestamp()});
      await batch.commit();
    },
    async revoke(id){
      // Leave a permanent, empty tombstone so an old URL cannot be reissued.
      const batch=sdk.writeBatch(db);
      batch.update(sdk.doc(db,'coachLinks',id),{cipher:'',revokedAt:sdk.serverTimestamp()});
      batch.delete(sdk.doc(db,'lineupUsers',owner,'issuedLinks',id));
      await batch.commit();
    }
  };
}

export async function startCloudSync(options){
  const {db,dbSdk,auth,authSdk}=await firebaseClient();
  const deviceId = options.deviceId;
  const path = uid => dbSdk.doc(db, 'lineupUsers', uid, 'workspace', options.studio?'studioV3':'current');
  const adapter = {
    watch(uid, next, fail){
      return dbSdk.onSnapshot(path(uid), { includeMetadataChanges:true }, snapshot => {
        // A cached absence is not proof that the cloud workspace is empty.
        if(snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) return;
        next(snapshot.exists() ? snapshot.data() : null);
      }, error => fail(Object.assign(new Error(friendlyError(error)), { code:error.code })));
    },
    async commit(uid, expected, payload){
      try{
        return await dbSdk.runTransaction(db, async transaction => {
          const ref = path(uid);
          const snapshot = await transaction.get(ref);
          const remote = snapshot.exists() ? snapshot.data() : null;
          if((remote?.revision || 0) !== expected) return { ok:false, remote };
          const data = { schema:1, revision:expected + 1, payload, deviceId, updatedAt:dbSdk.serverTimestamp() };
          transaction.set(ref, data);
          return { ok:true, remote:data };
        });
      }catch(error){
        if(['aborted','permission-denied'].includes(error.code)){
          const latest=await dbSdk.getDocFromServer(path(uid));
          if(latest.exists()&&latest.data().revision>expected)return {ok:latest.data().payload===payload,remote:latest.data()};
        }
        throw Object.assign(new Error(friendlyError(error)), { code:error.code });
      }
    }
  };
  const sync = new WorkspaceSync({ ...options, adapter });
  let bootstrapTimer,attempts=0,authGeneration=0;
  async function connectUser(user,generation){
    if(!user||auth.currentUser?.uid!==user.uid||generation!==authGeneration)return;
    clearTimeout(bootstrapTimer);
    try{
      if(options.studio && !sync.meta.revision && (!sync.meta.owner || sync.meta.owner===user.uid)){
        const latest=await dbSdk.getDocFromServer(path(user.uid));
        if(!latest.exists()){
          let old=await dbSdk.getDocFromServer(dbSdk.doc(db,'lineupUsers',user.uid,'workspace','studio'));
          if(!old.exists())old=await dbSdk.getDocFromServer(dbSdk.doc(db,'lineupUsers',user.uid,'workspace','current'));
          if(old.exists()){
            const original=validateWorkspace(JSON.parse(old.data().payload));
            if(generation!==authGeneration)return;
            await options.onLegacy?.(original,user.uid);
            if(generation!==authGeneration)return;
            const draft={schema:1,schemaVersion:3,state:original.state,history:[]};
            await adapter.commit(user.uid,0,canonical(validateWorkspace(draft)));
          }
        }
      }
      if(generation===authGeneration){attempts=0;sync.connect(user.uid);}
    }catch(error){
      if(generation!==authGeneration)return;
      // A failed legacy read must never be interpreted as an empty account.
      options.onStatus({status:navigator.onLine?'error':'offline',detail:friendlyError(error)});
      if(!/permission-denied|unauthenticated/.test(error.code||'')){
        bootstrapTimer=setTimeout(()=>connectUser(user,generation),Math.min(30000,1000*2**Math.min(5,attempts++)));
      }
    }
  }
  authSdk.onAuthStateChanged(auth, user => {
    authGeneration++;clearTimeout(bootstrapTimer);sync.disconnect(false);
    options.onAccount(user ? { email:user.email || '', name:user.displayName || '' } : null);
    options.onCatalog?.(user?catalogAdapter(db,dbSdk,user.uid):null);
    if(user)connectUser(user,authGeneration);else sync.disconnect();
  });
  window.addEventListener('online', () => sync.reconnect());
  window.addEventListener('offline', () => { if(sync.uid) sync.emit('offline'); });
  window.addEventListener('pageshow', () => sync.reconnect());
  document.addEventListener('visibilitychange', () => {
    if(document.visibilityState === 'visible') sync.reconnect();
    else sync.flush();
  });
  document.addEventListener('focusout', () => setTimeout(() => sync.resume(),0));
  return {
    changed:() => sync.changed(),
    retry:() => connectUser(auth.currentUser,authGeneration),
    resume:() => sync.resume(),
    async login(){
      try{
        const provider = new authSdk.GoogleAuthProvider();
        provider.setCustomParameters({ prompt:'select_account' });
        await authSdk.signInWithPopup(auth, provider);
      }catch(error){ throw new Error(friendlyError(error)); }
    },
    async logout(){ sync.disconnect(); await authSdk.signOut(auth); },
    useRemote:() => sync.useRemote(),
    useLocal:() => sync.useLocal()
  };
}
