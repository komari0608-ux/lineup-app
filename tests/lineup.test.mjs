import {syntheticIndex} from './synthetic-index.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { WorkspaceSync, canonical, validateWorkspace, mergeWorkspaces } from '../cloud-sync.mjs';

const html = syntheticIndex(fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8'));
const mainScript = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)][1][1];
export function editor(initialStorage = {}){
  const storage = new Map(Object.entries(initialStorage));
  const node = { textContent:'', classList:{ toggle(){} }, hidden:false };
  const context = { console, setTimeout, clearTimeout, TextEncoder,
    localStorage:{ getItem:key => storage.get(key) ?? null, setItem:(key,value) => storage.set(key,String(value)) },
    document:{ getElementById:() => node, documentElement:{dataset:{}}, querySelector:() => null }, window:{ matchMedia:() => ({ matches:false }) }
  };
  vm.createContext(context);
  const source = mainScript.replace(/  setupStartupSplash\(\);[\s\S]*?\n\}\)\(\);\s*$/, `
    render = () => {}; renderHistory = () => {}; renderCoachPreview = () => {};
    showToast = () => {}; startTapFeedback = () => {};
    startSwapAnimation = ({commit}) => commit();
    thisUnused();
  })();`.replace('thisUnused();', `globalThis.api = {
      createDefaultState, normalizeState, ensureStructures, buildCoachPlan, buildCompactCoachTable, buildSimpleShareTextForState,
      handlePlayerTap, handleDefenseTap, substituteNineMode, getLineupAt, effectivePosition,
      swapDefensePositionsAtInning, resetCurrentDefense, applyWorkspacePayload, swapInitialOrder,
      editInningSnapshot,inningSnapshot,
      saveState, loadState, saveSavedOrders, loadSavedOrders, workspacePayload,
      createOrderImageBlob,
      createNewOrderState, createSavedOrderSnapshot, hasUnsavedOrderChanges, orderContentKey,
      currentThemeKey, setAppTheme,
      set:st => { state = normalizeState(st); selectedSwapId = null; selectedDefense = null; },
      get:() => state,
      selected:inning => { state.selectedInning = inning; selectedSwapId = null; selectedDefense = null; }
    };`));
  vm.runInContext(source, context);
  return { api:context.api, context, storage };
}

function nine(){
  const { api } = editor();
  const st = api.createDefaultState();
  st.battingMode = 'nine'; st.game.innings = 6;
  api.set(st);
  return api;
}

test('initial tap swaps batting order with player defense; inning taps cannot swap active batters', () => {
  const api = nine();
  const pos1 = api.effectivePosition('p1',1), pos2 = api.effectivePosition('p2',1);
  api.handlePlayerTap('p1'); api.handlePlayerTap('p2');
  assert.equal(api.getLineupAt(1)[0],'p2');
  assert.equal(api.effectivePosition('p1',1),pos1); assert.equal(api.effectivePosition('p2',1),pos2);
  api.selected(3);
  const before = [...api.getLineupAt(3)];
  api.handlePlayerTap('p1'); api.handlePlayerTap('p2');
  assert.deepEqual([...api.getLineupAt(3)],before);
});

test('defense chips swap only from the selected inning; bench substitution retains batting slot', () => {
  const api = nine(); api.selected(3);
  const before1 = api.effectivePosition('p1',2), before2 = api.effectivePosition('p2',2);
  api.handleDefenseTap('p1'); api.handleDefenseTap('p2');
  assert.equal(api.effectivePosition('p1',3),before2);
  assert.equal(api.effectivePosition('p2',3),before1);
  assert.equal(api.effectivePosition('p1',2),before1);
  api.handlePlayerTap('p1'); api.handlePlayerTap('p10');
  assert.equal(api.getLineupAt(3)[0],'p10');
  assert.equal(api.getLineupAt(2)[0],'p1');
});

test('multiple replacements and re-entry stay under one of nine batting slots', () => {
  const api = nine();
  api.substituteNineMode('p1','p10',3);
  api.substituteNineMode('p10','p1',5);
  const plan = api.buildCoachPlan(api.get());
  assert.equal(plan.slots.length,9);
  assert.deepEqual(JSON.parse(JSON.stringify(plan.slots[0].segments.map(s => [s.id,s.start,s.end]))),[['p1',1,2],['p10',3,4],['p1',5,6]]);
  const text = api.buildSimpleShareTextForState(api.get());
  assert.match(text,/1番 選手A　初期：三 \/ 想定1：交代 \/ 想定2：三/);
  assert.match(text,/→ 選手J　想定1：三 \/ 想定2：交代/);
  assert.doesNotMatch(text,/10番/);
  assert.doesNotMatch(text,/回|メモ/);
  const table = api.buildCompactCoachTable(api.get());
  assert.deepEqual(Array.from(table.columns, c => c.label), ['初期','想定1','想定2']);
  assert.deepEqual(Array.from(table.columns, c => c.inning), [1,3,5]);
  assert.equal(table.rows.length,10);
  assert.deepEqual(Array.from(table.rows.filter(r => r.slot === 1), r => [r.id,r.order]), [['p1',1],['p10',null]]);
  assert.deepEqual(Array.from(table.rows[0].cells, c => c.kind), ['start','exit','change']);
  assert.deepEqual(Array.from(table.rows[1].cells, c => c.kind), ['empty','change','exit']);
});

test('all-batting defense changes retain all batters and never imply leaving the batting order', () => {
  const {api} = editor(); api.selected(3);
  api.handlePlayerTap('p1'); api.handlePlayerTap('p10');
  const plan = api.buildCoachPlan(api.get());
  assert.equal(plan.slots.length,10);
  assert.ok(plan.slots.every(slot => slot.segments.length === 1));
  const text = api.buildSimpleShareTextForState(api.get());
  assert.match(text,/全員打ち：ベンチの選手も打順/);
  assert.match(text,/10番 選手J　初期：ベ \/ 想定1：三/);
  assert.ok(api.buildCompactCoachTable(api.get()).rows.every(row => !row.substitute));
});

test('only actual changes create share columns; unchanged positions remain readable', () => {
  const api = nine();
  api.get().defenseChanges.p1 = {2:api.effectivePosition('p1',1)};
  assert.deepEqual(Array.from(api.buildCompactCoachTable(api.get()).columns, c => c.label), ['初期']);
  api.selected(4); api.handleDefenseTap('p1'); api.handleDefenseTap('p2');
  const table = api.buildCompactCoachTable(api.get());
  assert.deepEqual(Array.from(table.columns, c => c.label), ['初期','想定1']);
  assert.equal(table.columns[1].inning,4);
  assert.equal(table.rows[0].cells[1].kind,'change');
  assert.equal(table.rows[2].cells[1].text,'―');
  assert.equal(table.unused[0].id,'p10');
  assert.doesNotMatch(api.buildSimpleShareTextForState(api.get()),/10番/);
});

test('first-inning selection stays separate from initial batting-order editing after reload', () => {
  const api = nine();
  api.substituteNineMode('p1','p10',3);
  const saved = JSON.parse(JSON.stringify(api.get())); saved.selectedInning = 1;
  api.set(saved);
  assert.equal(api.get().selectedInning,1);
  const before = [...api.getLineupAt(1)];
  api.handlePlayerTap('p1'); api.handlePlayerTap('p2');
  assert.deepEqual([...api.getLineupAt(1)],before);
  assert.equal(api.getLineupAt(3)[0],'p10');
  assert.equal(api.getLineupAt(2)[0],'p1');
});

test('fifth and ninth innings remain editable while shared scenarios are consecutive', () => {
  const api = nine();
  api.get().game.innings = 9; api.ensureStructures();
  api.selected(5); api.handleDefenseTap('p1'); api.handleDefenseTap('p2');
  const fifthPosition = api.effectivePosition('p1',5);
  api.selected(9); api.handleDefenseTap('p1'); api.handleDefenseTap('p2');
  assert.equal(api.effectivePosition('p1',8),fifthPosition);
  assert.notEqual(api.effectivePosition('p1',9),fifthPosition);
  api.saveState(); api.set(api.loadState());
  assert.equal(api.get().selectedInning,9);
  assert.equal(api.get().game.innings,9);
  const table = api.buildCompactCoachTable(api.get());
  assert.deepEqual(Array.from(table.columns, c => [c.inning,c.label]), [[1,'初期'],[5,'想定1'],[9,'想定2']]);
  assert.doesNotMatch(api.buildSimpleShareTextForState(api.get()),/[1-9]回/);
});

test('absent players are excluded and share output does not depend on the selected inning', () => {
  const api = nine(); api.get().attendanceByPlayerId.p10 = 'absent';
  api.ensureStructures();
  const before = api.buildSimpleShareTextForState(api.get());
  assert.doesNotMatch(before,/選手J/);
  api.selected(6);
  assert.equal(api.buildSimpleShareTextForState(api.get()),before);
});

test('registered players, replacement plans and saved histories survive local reload', () => {
  const api = nine(); api.get().players[0].nickname = '確認用選手';
  api.substituteNineMode('p1','p10',3); api.saveState();
  const snapshot = api.loadState();
  assert.equal(snapshot.players[0].nickname,'確認用選手');
  assert.equal(snapshot.lineupByInning[3][0],'p10');
  api.saveSavedOrders([{id:'saved-test',state:snapshot}]);
  assert.equal(api.loadSavedOrders()[0].state.lineupByInning[3][0],'p10');
  assert.doesNotThrow(() => validateWorkspace(api.workspacePayload()));
});

function payload(label = '試合A'){
  const {api} = editor();
  const value = JSON.parse(JSON.stringify(api.workspacePayload()));
  value.state.game.opponent = label;
  return value;
}
function fixture(t, { local=payload(), remote=null, meta={}, meaningful=true, online=true } = {}){
  const f = { local, remote, meta, meaningful, online, writes:0, backups:[], status:null, listeners:[] };
  f.adapter = {
    watch(uid,next){ f.listeners.push(next); next(f.remote); return () => {}; },
    async commit(uid, expected, data){
      if((f.remote?.revision || 0) !== expected) return { ok:false, remote:f.remote };
      f.remote = { schema:1, revision:expected + 1, payload:data };
      f.writes++;
      return { ok:true, remote:f.remote };
    }
  };
  f.sync = new WorkspaceSync({
    adapter:f.adapter, getPayload:() => f.local, applyPayload:value => { f.local = value; },
    emptyPayload:() => payload(''), hasLocalData:() => f.meaningful, markLocalData:() => { f.meaningful = true; },
    readMeta:() => f.meta, writeMeta:value => { f.meta = value; }, backup:(value,label) => f.backups.push({value,label}),
    onStatus:status => { f.status = status; }, online:() => f.online, delay:100000
  });
  t.after(() => f.sync.disconnect());
  return f;
}
const remoteData = (value,revision=1) => ({schema:1,revision,payload:canonical(value)});

test('fresh device downloads cloud data without overwriting it', async t => {
  const f = fixture(t,{remote:remoteData(payload('クラウド')),meaningful:false});
  await f.sync.connect('user');
  assert.equal(f.local.state.game.opponent,'クラウド'); assert.equal(f.writes,0); assert.equal(f.status.status,'synced');
});
test('first upload to an empty cloud preserves the existing local workspace', async t => {
  const f = fixture(t);
  await f.sync.connect('user'); await f.sync.flush();
  assert.equal(f.writes,1); assert.equal(f.remote.payload,canonical(f.local));
});
test('existing local and cloud data require a choice and keep a recovery backup', async t => {
  const f = fixture(t,{remote:remoteData(payload('クラウド'))});
  await f.sync.connect('user'); await f.sync.flush();
  assert.equal(f.writes,0); assert.equal(f.status.status,'conflict');
  await f.sync.useRemote();
  assert.equal(f.backups[0].value.state.game.opponent,'試合A'); assert.equal(f.local.state.game.opponent,'クラウド');
});
test('two-device write race is detected by revision rather than silently overwriting', async t => {
  const original = payload();
  const f = fixture(t,{remote:remoteData(original),local:original});
  await f.sync.connect('user');
  f.local = payload('PC編集'); f.sync.changed();
  f.remote = remoteData(payload('スマホ編集'),2);
  await f.sync.flush();
  assert.equal(f.writes,0); assert.equal(f.status.status,'conflict');
  assert.equal(f.local.state.game.opponent,'PC編集');
  await f.sync.useLocal();
  assert.equal(f.remote.revision,3); assert.equal(f.remote.payload,canonical(f.local)); assert.equal(f.backups.length,2);
});
test('offline edits stay local and reconnecting detects conflicting cloud edits', async t => {
  const f = fixture(t,{remote:remoteData(payload()),local:payload()});
  await f.sync.connect('user'); f.online=false;
  f.local=payload('オフライン編集'); f.sync.changed(); await f.sync.flush();
  assert.equal(f.status.status,'offline'); assert.equal(f.writes,0);
  f.online=true; f.sync.receive(remoteData(payload('別端末'),2));
  assert.equal(f.status.status,'conflict'); assert.equal(f.local.state.game.opponent,'オフライン編集');
});
test('changing accounts never automatically uploads the previous account workspace', async t => {
  const f = fixture(t,{meta:{owner:'previous',revision:1,baseData:canonical(payload())}});
  await f.sync.connect('new-user'); await f.sync.flush();
  assert.equal(f.status.status,'account'); assert.equal(f.writes,0);
});
test('own snapshot arriving before commit acknowledgement does not report a conflict', async t => {
  const f = fixture(t,{remote:remoteData(payload()),local:payload()}); await f.sync.connect('user');
  f.adapter.commit = async (uid,expected,data) => {
    const remote=remoteData(JSON.parse(data),expected+1); f.sync.receive(remote); return {ok:true,remote};
  };
  f.local=payload('編集中'); f.sync.changed(); await f.sync.flush();
  assert.equal(f.status.status,'synced'); assert.equal(f.sync.conflict,false);
});
test('cloud workspace disappearance does not silently recreate old data', async t => {
  const f=fixture(t,{remote:remoteData(payload())}); await f.sync.connect('user');
  f.sync.receive(null); await f.sync.flush();
  assert.equal(f.status.status,'conflict'); assert.equal(f.writes,0);
});
test('edits made during an in-flight write are sent in a subsequent revision', async t => {
  const f=fixture(t,{remote:remoteData(payload())}); await f.sync.connect('user');
  let finish;
  const commit=f.adapter.commit;
  f.adapter.commit=(...args) => new Promise(resolve => { finish=async () => resolve(await commit(...args)); });
  f.local=payload('最初の編集'); f.sync.changed(); const pending=f.sync.flush();
  f.local=payload('続きの編集'); f.sync.changed(); await finish(); await pending;
  assert.notEqual(f.meta.baseData,canonical(f.local));
  f.adapter.commit=commit; await f.sync.flush();
  assert.equal(f.remote.payload,canonical(f.local)); assert.equal(f.remote.revision,3);
});
test('late commit acknowledgements after sign-out cannot update another account session', async t => {
  const f=fixture(t,{remote:remoteData(payload())}); await f.sync.connect('user');
  let finish;
  f.adapter.commit=(uid,expected,data) => new Promise(resolve => { finish=() => resolve({ok:true,remote:remoteData(JSON.parse(data),expected+1)}); });
  f.local=payload('編集中'); f.sync.changed(); const pending=f.sync.flush();
  f.sync.disconnect(); const saved=f.meta; finish(); await pending;
  assert.equal(f.sync.uid,null); assert.equal(f.meta,saved); assert.equal(f.status.status,'local');
});
test('invalid backups and unsafe player IDs are rejected before changing state', () => {
  const value=payload(); value.state.players[0].id='__proto__';
  assert.throws(() => validateWorkspace(value));
  assert.throws(() => validateWorkspace({schema:1,state:{},history:[]}));
});

test('viewing an inning is pure even when legacy data contains redundant changes', () => {
  const api = nine();
  api.get().defenseChanges.p1 = { 4:api.effectivePosition('p1',1) };
  const before = JSON.stringify(api.get());
  for(const inning of [6,2,3,1,6]) api.getLineupAt(inning);
  assert.equal(JSON.stringify(api.get()),before);
});

test('editing the past preserves a later replacement and re-entry checkpoint', () => {
  const api = nine();
  api.substituteNineMode('p1','p10',3);
  api.substituteNineMode('p10','p1',5);
  const later = [3,4,5,6].map(i => ({ line:[...api.getLineupAt(i)], positions:api.get().players.map(p => api.effectivePosition(p.id,i)) }));
  api.substituteNineMode('p2','p10',2);
  assert.equal(api.getLineupAt(1)[1],'p2');
  assert.equal(api.getLineupAt(2)[1],'p10');
  assert.deepEqual([3,4,5,6].map(i => ({ line:[...api.getLineupAt(i)], positions:api.get().players.map(p => api.effectivePosition(p.id,i)) })),later);
});

test('resetting an inning restores both lineup and defense without losing later history', () => {
  const api = nine(); api.substituteNineMode('p1','p10',3); api.substituteNineMode('p10','p1',5);
  api.selected(3); api.resetCurrentDefense();
  assert.equal(api.getLineupAt(3)[0],'p1');
  assert.equal(api.effectivePosition('p1',3),api.effectivePosition('p1',2));
  assert.equal(api.effectivePosition('p10',3),'B');
  assert.equal(api.getLineupAt(5)[0],'p1');
});

test('selected inning is included in automatic sharing', () => {
  const api = nine(); api.selected(4);
  assert.equal(api.workspacePayload().state.selectedInning,4);
});

test('reconnect with unchanged cloud automatically uploads unsent local edits', async t => {
  const base=payload();
  const f=fixture(t,{local:payload('未送信'),remote:remoteData(base),meta:{owner:'user',revision:1,baseData:canonical(base)}});
  await f.sync.connect('user'); await f.sync.flush();
  assert.equal(f.sync.conflict,false);
  assert.equal(JSON.parse(f.remote.payload).state.game.opponent,'未送信');
});

test('independent field and player edits merge automatically after a write race', async t => {
  const base=payload(), local=payload(), remote=payload();
  local.state.game.place='PC球場'; local.state.players[0].number='12';
  remote.state.game.opponent='スマホ対戦相手'; remote.state.players[1].nickname='スマホ選手';
  const f=fixture(t,{local,remote:remoteData(remote,2),meta:{owner:'user',revision:1,baseData:canonical(base)}});
  await f.sync.connect('user'); await f.sync.flush();
  assert.equal(f.sync.conflict,false); assert.equal(f.remote.revision,3);
  assert.equal(f.local.state.game.place,'PC球場'); assert.equal(f.local.state.game.opponent,'スマホ対戦相手');
  assert.equal(f.local.state.players[0].number,'12'); assert.equal(f.local.state.players[1].nickname,'スマホ選手');
});

test('disjoint simultaneous defense changes and substitutions merge into a valid inning', () => {
  const a=nine(), b=nine(), base=JSON.parse(JSON.stringify(a.workspacePayload()));
  a.substituteNineMode('p1','p10',3); b.swapDefensePositionsAtInning('p3','p4',3);
  const merged=mergeWorkspaces(base,JSON.parse(JSON.stringify(a.workspacePayload())),JSON.parse(JSON.stringify(b.workspacePayload())));
  assert.deepEqual(merged.conflicts,[]);
  a.set(merged.payload.state);
  assert.equal(a.getLineupAt(3)[0],'p10');
  assert.equal(a.effectivePosition('p1',3),'B'); assert.equal(a.effectivePosition('p10',3),'5');
  assert.equal(a.effectivePosition('p3',3),'2'); assert.equal(a.effectivePosition('p4',3),'8');
  assert.equal(a.getLineupAt(2)[0],'p1');
});

test('overlapping substitutions never create duplicate players or lose either local version', () => {
  const a=nine(), b=nine(), base=JSON.parse(JSON.stringify(a.workspacePayload()));
  a.substituteNineMode('p1','p10',3); b.substituteNineMode('p2','p10',3);
  const local=JSON.parse(JSON.stringify(a.workspacePayload())), remote=JSON.parse(JSON.stringify(b.workspacePayload()));
  const before=canonical([base,local,remote]);
  assert.ok(mergeWorkspaces(base,local,remote).conflicts.length);
  assert.equal(canonical([base,local,remote]),before);
});

test('separate saved records merge by ID, and conflicting edits to one record are protected', () => {
  const base=payload(), local=payload(), remote=payload();
  local.history=[{id:'pc-record',state:payload('PC').state}]; remote.history=[{id:'phone-record',state:payload('スマホ').state}];
  const merged=mergeWorkspaces(base,local,remote);
  assert.deepEqual(merged.conflicts,[]); assert.equal(merged.payload.history.length,2);
  base.history=[{id:'one',state:payload().state}];
  local.history=[{id:'one',state:payload('PC').state}]; remote.history=[{id:'one',state:payload('スマホ').state}];
  assert.ok(mergeWorkspaces(base,local,remote).conflicts.includes('history.one'));
});

test('simultaneous navigation converges without blocking later edits', () => {
  const base=payload(), local=payload(), remote=payload();
  local.state.selectedInning=2; remote.state.selectedInning=5;
  const merged=mergeWorkspaces(base,local,remote);
  assert.deepEqual(merged.conflicts,[]); assert.equal(merged.payload.state.selectedInning,5);
});

test('focused input defers remote rendering, then merges current typing when editing ends', async t => {
  const base=payload(), f=fixture(t,{local:payload(),remote:remoteData(base)});
  let busy=true;
  f.sync.o.canApply=() => !busy;
  await f.sync.connect('user');
  const remote=payload(); remote.state.players[1].number='21';
  f.sync.receive(remoteData(remote,2));
  f.local.state.game.opponent='入力中の文字'; f.sync.changed();
  assert.equal(f.local.state.players[1].number,'');
  busy=false; f.sync.resume(); await f.sync.flush();
  assert.equal(f.sync.conflict,false);
  assert.equal(f.local.state.players[1].number,'21'); assert.equal(f.local.state.game.opponent,'入力中の文字');
});

test('newer remote snapshot received during an in-flight write is merged after acknowledgement', async t => {
  const f=fixture(t,{remote:remoteData(payload()),local:payload()}); await f.sync.connect('user');
  let finish;
  f.adapter.commit=(uid,expected,data) => new Promise(resolve => { finish=() => resolve({ok:true,remote:remoteData(JSON.parse(data),2)}); });
  f.local.state.game.place='PC'; f.sync.changed(); const pending=f.sync.flush();
  const next=JSON.parse(canonical(f.local)); next.state.game.opponent='スマホ';
  f.sync.receive(remoteData(next,3));
  f.local.state.players[0].number='30';
  finish(); await pending;
  assert.equal(f.sync.conflict,false); assert.equal(f.meta.revision,3);
  assert.equal(f.local.state.game.opponent,'スマホ'); assert.equal(f.local.state.players[0].number,'30');
});

test('temporary write errors retry without another edit or manual sharing', async t => {
  const f=fixture(t,{remote:remoteData(payload()),local:payload()});
  f.sync.o.retryDelay=5; f.sync.o.delay=1;
  await f.sync.connect('user');
  const commit=f.adapter.commit; let attempts=0;
  f.adapter.commit=(...args) => { if(++attempts===1) throw new Error('temporary'); return commit(...args); };
  f.local.state.game.place='復旧'; f.sync.changed();
  await new Promise(resolve => setTimeout(resolve,80));
  assert.equal(attempts,2); assert.equal(f.status.status,'synced');
});

test('ended snapshot subscriptions automatically reconnect', async t => {
  const f=fixture(t,{remote:remoteData(payload()),local:payload()});
  f.sync.o.retryDelay=5; let attempts=0;
  f.adapter.watch=(uid,next,fail) => { if(++attempts===1) queueMicrotask(() => fail(new Error('temporary'))); else next(f.remote); return () => {}; };
  await f.sync.connect('user');
  await new Promise(resolve => setTimeout(resolve,80));
  assert.equal(attempts,2); assert.equal(f.status.status,'synced');
});

test('legacy migration preserves inning states and hidden later innings after reload', () => {
  const api=nine(); api.get().game.innings=9; api.ensureStructures();
  api.substituteNineMode('p1','p10',8);
  api.get().game.innings=6; api.ensureStructures();
  api.swapDefensePositionsAtInning('p2','p3',2); api.saveState(); api.set(api.loadState());
  api.get().game.innings=9; api.ensureStructures();
  assert.equal(api.getLineupAt(8)[0],'p10');
  assert.equal(api.effectivePosition('p2',8),'6');
});

test('new game preserves the roster and initial order while resetting match-specific progress', () => {
  const api=nine(); api.get().players[0].number='12'; api.get().game.opponent='前の相手';
  Object.assign(api.get().game,{date:'2020-01-02',place:'前の球場',start:'09:45',limit:'105',format:'公式戦',innings:9});
  api.ensureStructures();
  api.get().attendanceByPlayerId.p10='absent'; api.get().currentSavedOrderId='previous';
  api.swapDefensePositionsAtInning('p2','p3',2); api.selected(4);
  const before=JSON.stringify(api.get()), next=api.createNewOrderState(api.get());
  assert.equal(JSON.stringify(api.get()),before);
  assert.deepEqual(next.players,api.get().players); assert.deepEqual(next.battingOrder,api.get().battingOrder);
  assert.deepEqual(next.startPositions,api.get().startPositions);
  assert.equal(next.game.opponent,''); assert.equal(next.game.start,'');
  assert.equal(next.game.place,''); assert.equal(next.game.limit,'');
  assert.equal(next.game.format,'時間制'); assert.equal(next.game.innings,6);
  assert.notEqual(next.game.date,'2020-01-02'); assert.equal(next.battingMode,'nine');
  assert.equal(next.selectedInning,0); assert.equal(next.currentSavedOrderId,'');
  assert.equal(Object.keys(next.defenseChanges).length,0); assert.equal(next.inningCheckpoints.length,0);
  assert.equal(Object.keys(next.attendanceByPlayerId).length,0);
  api.set(next); assert.equal(api.hasUnsavedOrderChanges(),false);
  api.saveState(); api.set(api.loadState()); assert.equal(api.hasUnsavedOrderChanges(),false);
});

test('only game content changes require saving; navigation and appearance never dirty a saved order', () => {
  const {api}=editor(); assert.equal(api.hasUnsavedOrderChanges(),false);
  api.get().game.opponent='対戦相手'; assert.equal(api.hasUnsavedOrderChanges(),true);
  const record=api.createSavedOrderSnapshot(); api.saveSavedOrders([record]);
  api.get().currentSavedOrderId=record.id;
  assert.equal(api.hasUnsavedOrderChanges(),false);
  api.selected(3); api.get().settings.displayMode='full'; api.get().settings.fontFamily='biz-ud'; api.setAppTheme('dark');
  assert.equal(api.hasUnsavedOrderChanges(),false);
  api.swapDefensePositionsAtInning('p1','p2',3); assert.equal(api.hasUnsavedOrderChanges(),true);
  api.swapDefensePositionsAtInning('p1','p2',3);
  api.get().players[0].number='10'; assert.equal(api.hasUnsavedOrderChanges(),true);
  assert.equal(record.state.newOrderBaseline,undefined);
});

test('legacy unsaved drafts and drafts with a deleted linked record still require a save choice', () => {
  const {api}=editor(); delete api.get().newOrderBaseline;
  assert.equal(api.hasUnsavedOrderChanges(),true);
  const record=api.createSavedOrderSnapshot(); api.saveSavedOrders([record]);
  api.get().currentSavedOrderId=record.id; assert.equal(api.hasUnsavedOrderChanges(),false);
  api.saveSavedOrders([]); assert.equal(api.hasUnsavedOrderChanges(),true);
});

test('new games never mutate saved snapshots and distinct matches do not share dirty tracking', () => {
  const {api}=editor(); const record=api.createSavedOrderSnapshot(); api.saveSavedOrders([record]);
  const saved=JSON.stringify(api.loadSavedOrders());
  api.set(api.createNewOrderState(api.get())); api.get().game.opponent='別の試合';
  assert.equal(api.hasUnsavedOrderChanges(),true);
  assert.equal(JSON.stringify(api.loadSavedOrders()),saved);
});

test('explicit local theme survives old snapshots, reload and shared state without synchronizing theme changes', () => {
  const {api,storage}=editor(); const old=api.createDefaultState(); old.settings.themeMode='light';
  api.setAppTheme('dark'); api.set(old);
  assert.equal(api.currentThemeKey(),'dark');
  api.saveState();
  const reopened=editor(Object.fromEntries(storage)); assert.equal(reopened.api.currentThemeKey(),'dark');
  const record=api.createSavedOrderSnapshot(); api.saveSavedOrders([record]);
  const before=JSON.stringify(api.workspacePayload()); api.setAppTheme('light');
  assert.equal(JSON.stringify(api.workspacePayload()),before);
  // Preserve legacy shared metadata, without letting it control local appearance
  // or repeatedly deleting/restoring it against an older open client.
  assert.equal(api.workspacePayload().state.settings.themeMode,'light');
  assert.equal(api.workspacePayload().history[0].state.settings.themeMode,'light');
});

test('legacy theme is migrated only when no device theme preference exists', () => {
  const {api}=editor(); const old=api.createDefaultState(); old.settings.themeMode='dark';
  const data={lineupPlannerV10OrderInlineGame:JSON.stringify(old)};
  assert.equal(editor(data).api.currentThemeKey(),'dark');
  assert.equal(editor({...data,lineupPlannerTheme:'light'}).api.currentThemeKey(),'light');
});

test('moving batting slots carries all later replacements and re-entry with the slot',()=>{
  const api=nine();
  api.substituteNineMode('p1','p10',3);
  api.substituteNineMode('p10','p1',5);
  api.swapInitialOrder('p1','p2');
  for(const inning of [1,2,3,4,5,6]){
    const lineup=api.getLineupAt(inning);
    assert.equal(lineup[0],'p2');
    assert.equal(lineup[1],inning===3||inning===4?'p10':'p1');
    assert.equal(new Set(lineup).size,9);
    assert.equal(api.effectivePosition(lineup[1],inning),'5');
  }
});
test('copying a range restores the previously configured state immediately after its end',()=>{
  const api=nine();
  api.substituteNineMode('p1','p10',3);api.swapDefensePositionsAtInning('p3','p4',5);
  const outside=api.inningSnapshot(api.get(),6),start=api.inningSnapshot(api.get(),1);
  api.editInningSnapshot(3,row=>Object.assign(row,start),5);api.saveState();api.set(api.loadState());
  for(const n of [3,4,5])assert.deepEqual(api.inningSnapshot(api.get(),n),start);
  assert.deepEqual(api.inningSnapshot(api.get(),6),outside);
});
test('switching matches cannot blend an older pending edit into the new draft',()=>{
  const base=payload();base.state.matchId='match-a';
  const remote=structuredClone(base),local=structuredClone(base);
  remote.state.matchId='match-b';local.state.game.place='old match';
  assert.deepEqual(mergeWorkspaces(base,local,remote).conflicts,['state.matchId']);
  local.state.game.place=base.state.game.place;local.state.selectedInning=4;
  const result=mergeWorkspaces(base,local,remote);
  assert.deepEqual(result.conflicts,[]);assert.equal(result.payload.state.matchId,'match-b');
});
test('custom lineups above and below nine never duplicate field positions',()=>{
  for(const count of [7,8,10]){
    const api=nine(),st=api.get();st.batCount=count;st.lineupByInning={};api.set(st);
    assert.equal(api.getLineupAt(1).length,count);
    const assigned=Object.values(st.startPositions).filter(p=>p!=='B');
    assert.equal(assigned.length,Math.min(count,9));assert.equal(new Set(assigned).size,assigned.length);
    assert.doesNotThrow(()=>validateWorkspace(api.workspacePayload()));
  }
});

test('season rollover and a registration edit merge in either order, competing changes stay separate',()=>{
  const window={};
  vm.runInNewContext(fs.readFileSync(new URL('../library.js', import.meta.url),'utf8'),{window});
  const merge=window.SkyLibrary.mergeDirectory;
  const base={year:'2027',players:[{id:'p1',number:'7'}],retired:[]};
  const next={...base,players:[{id:'p1',number:'42'}]};
  const draft={...base,draft:{players:next.players}};
  for(const [a,b] of [[next,draft],[draft,next]]){
    const merged=merge(base,a,b);
    assert.equal(merged.players[0].number,'42');assert.equal(merged.draft.players[0].number,'42');
  }
  assert.equal(merge(base,next,{...base,players:[],retired:base.players}),null);
  assert.equal(merge(base,draft,{...base,draft:{players:[]}}),null);
});
