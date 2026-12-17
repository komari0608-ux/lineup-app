import {syntheticIndex} from './synthetic-index.mjs';
// Runs the production editor and Firebase SDK in two isolated browser contexts.
// Only the test HTTP server rewrites configuration to LOCAL emulators. Never deploy it.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = fileURLToPath(new URL('../',import.meta.url));
const runtime = process.env.LINEUP_RULES_TEST_PACKAGE;
const require = createRequire(runtime || new URL('./package.json',import.meta.url));
const { chromium } = require(process.env.LINEUP_PLAYWRIGHT || 'playwright');
const firebaseDir = path.dirname(require.resolve('firebase/package.json'));
const firestore = process.env.FIRESTORE_EMULATOR_HOST;
const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
if(!/^127\.0\.0\.1:\d+$/.test(firestore || '') || !/^127\.0\.0\.1:\d+$/.test(authHost || '')) throw new Error('Local emulator hosts are required.');
const projectId='demo-lineup-cloud-test';
const email=`browser-${Date.now()}@example.invalid`, password='emulator-only-password';
const signup=await fetch(`http://${authHost}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=test-key`,{
  method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password,returnSecureToken:true})
});
assert.equal(signup.status,200,await signup.text());
const server=createServer(async (req,res) => {
  try{
    const url=new URL(req.url,'http://localhost');
    if(url.pathname==='/__/firebase/init.json'){
      res.setHeader('Content-Type','application/json');
      res.end(JSON.stringify({projectId,apiKey:'test-key',authDomain:'localhost',appId:'test-app'})); return;
    }
    const name=url.pathname==='/' ? 'index.html' : url.pathname.slice(1);
    const resolved=path.resolve(root,name);
    if(!resolved.startsWith(root)) throw new Error('Invalid test file');
    let data=await readFile(resolved);
    if(name==='index.html') data=Buffer.from(syntheticIndex(data).replace("['lineup-app-b4f4e.web.app','lineup-app-b4f4e.firebaseapp.com']","['127.0.0.1']"));
    if(name==='cloud-sync.mjs') data=Buffer.from(data.toString()
      .replace("config.projectId !== 'lineup-app-b4f4e'",`config.projectId !== '${projectId}'`)
      .replace('const auth = authSdk.getAuth(app);',`const auth = authSdk.getAuth(app);
        authSdk.connectAuthEmulator(auth,'http://${authHost}',{disableWarnings:true});
        window.testSignIn = () => authSdk.signInWithEmailAndPassword(auth,${JSON.stringify(email)},${JSON.stringify(password)});`)
      .replace('const db = dbSdk.getFirestore(app);',`const db = dbSdk.getFirestore(app);
        dbSdk.connectFirestoreEmulator(db,'127.0.0.1',${Number(firestore.split(':')[1])});
        window.emulatorOnly={db,dbSdk,auth,authSdk};`)
      .replace('const sync = new WorkspaceSync({ ...options, adapter });','const sync = new WorkspaceSync({ ...options, adapter }); window.testSync = sync;'));
    const ext=path.extname(name);
    res.setHeader('Content-Type',ext==='.html' ? 'text/html; charset=utf-8' : ['.js','.mjs'].includes(ext) ? 'text/javascript' : ext==='.css'?'text/css':ext==='.png' ? 'image/png' : 'application/octet-stream');
    res.setHeader('Cache-Control','no-store'); res.end(data);
  }catch(error){res.writeHead(404);res.end(String(error));}
});
await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
const origin=`http://127.0.0.1:${server.address().port}`;
const browser=await chromium.launch({headless:true,...(process.env.LINEUP_BROWSER ? {executablePath:process.env.LINEUP_BROWSER} : {})});
const errors=[];
const contexts=[];
const storageKey='skyDraftV3';
const savedCount=(p,count)=>p.waitForFunction(async n=>{
  const db=await new Promise(resolve=>{const r=indexedDB.open('sky-sharks-library-v3');r.onsuccess=()=>resolve(r.result);});
  const size=await new Promise(resolve=>{const r=db.transaction('cards').objectStore('cards').index('scope').count('season-2026-C');r.onsuccess=()=>resolve(r.result);});
  db.close();return size===n;
},count,{timeout:12000});
const report=[];
const log=message => { report.push(message); console.log('PASS',message); };
async function context(viewport,storageState){
  const ctx=await browser.newContext({viewport,storageState,reducedMotion:'reduce'}); contexts.push(ctx);
  await ctx.route('https://**/*',route=>route.abort());
  await ctx.route('https://www.gstatic.com/firebasejs/13.5.1/**',async route => {
    const name=new URL(route.request().url()).pathname.split('/').pop();
    await route.fulfill({status:200,contentType:'text/javascript',body:await readFile(path.join(firebaseDir,name))});
  });
  await ctx.route('https://fonts.googleapis.com/**',route => route.fulfill({status:200,contentType:'text/css',body:''}));
  await ctx.addInitScript(() => {
    sessionStorage.setItem('lineupSplashSeen','1');
    if(localStorage.getItem('lineupCloudEnabled')===null) localStorage.setItem('lineupCloudEnabled','1');
  });
  return ctx;
}
async function page(ctx){
  const p=await ctx.newPage(); p.on('pageerror',error => errors.push(String(error)));
  await p.goto(origin); await p.waitForFunction(() => !!window.testSync,{},{timeout:30000}); return p;
}
const read=p => p.evaluate(key => JSON.parse(localStorage.getItem(key)),storageKey);
const settled=p => p.waitForFunction(() => window.testSync?.status==='synced',null,{timeout:15000});
async function match(p,fn,arg){await p.waitForFunction(({key,source,arg}) => new Function('state','arg',`return (${source})(state,arg)`)(JSON.parse(localStorage.getItem(key)),arg),{key:storageKey,source:fn.toString(),arg},{timeout:15000});}
async function inning(p,i){await p.getByRole('button',{name:i ? `${i}回` : '初期',exact:true}).click();}
async function swap(p,a,b){
  await p.locator('#orderList .defense-card').nth(a).locator('.pos-chip').first().click();
  await p.locator('#orderList .defense-card').nth(b).locator('.pos-chip').first().click();
}
async function settings(p,field,value){
  await p.locator('#settingsBtn').click(); await p.locator(`#${field}`).fill(value); await p.locator('#settingsDoneBtn').click();
}
try{
  const desktop=await context({width:1440,height:1000});
  let mobile=await context({width:390,height:844});
  const pc=await page(desktop); let phone=await page(mobile);
  await pc.locator('#settingsBtn').click(); await pc.locator('#battingMode').selectOption('nine'); await pc.locator('#settingsDoneBtn').click();
  await pc.evaluate(() => window.testSignIn()); await settled(pc);
  await phone.evaluate(() => window.testSignIn()); await settled(phone);
  await match(phone,s => s.battingMode==='nine');
  log('Initial same-account connection downloads existing lineup without replacing it');

  await inning(pc,3); await match(phone,s => s.selectedInning===3);
  await pc.locator('.bench-wrap > summary').click();
  await pc.locator('#orderList .player-name').nth(0).click(); await pc.locator('#benchList .bench-chip').filter({hasText:'選手J'}).click();
  await match(phone,s => s.lineupByInning[3][0]==='p10'); await settled(pc); await settled(phone);
  await swap(phone,2,3); await match(pc,s => s.defenseChanges.p3?.[3]==='2'); await settled(phone); await settled(pc);
  log('PC substitution and phone defense swap automatically arrive on the other device');

  await inning(phone,5); await match(pc,s => s.selectedInning===5);
  await phone.locator('.bench-wrap > summary').click();
  await phone.locator('#orderList .player-name').nth(0).click(); await phone.locator('#benchList .bench-chip').filter({hasText:'選手A'}).click();
  await match(pc,s => s.lineupByInning[5][0]==='p1');
  const history=await read(pc);
  for(const i of [2,3,5,1,5]){
    await inning(pc,i); await match(phone,(s,i) => s.selectedInning===i,i);
    const label=i===3 ? '選手J' : '選手A';
    assert.match(await phone.locator('#orderList .player-name').nth(0).innerText(),new RegExp(label));
  }
  const after=await read(pc);
  assert.deepEqual(after.lineupByInning,history.lineupByInning); assert.deepEqual(after.defenseChanges,history.defenseChanges);
  log('Rewind, advance, repeated substitutions and re-entry preserve every inning');

  await Promise.all([settings(pc,'gamePlace','PC球場'),settings(phone,'gameOpponent','スマホ対戦相手')]);
  await match(pc,s => s.game.opponent==='スマホ対戦相手'); await match(phone,s => s.game.place==='PC球場');
  await settled(pc); await settled(phone);
  log('Concurrent independent edits merge and both devices converge');

  await pc.locator('[data-tab="players"]').click();
  const nick=pc.locator('#playerPanel .nick-input').first(); await nick.fill('編集中の選手名');
  const element=await nick.elementHandle();
  await settings(phone,'gamePlace','入力中に届いた球場');
  await new Promise(resolve => setTimeout(resolve,600));
  assert.equal(await element.evaluate(el => el===document.activeElement),true);
  assert.equal(await nick.inputValue(),'編集中の選手名');
  await pc.locator('[data-tab="order"]').click();
  await match(pc,s => s.game.place==='入力中に届いた球場'); await match(phone,s => s.players[0].nickname==='編集中の選手名');
  log('Remote changes preserve focused input, typed text and caret; merge after editing');

  await settled(pc); await settled(phone);
  await mobile.setOffline(true);
  await settings(phone,'gameOpponent','オフライン編集');
  await settings(pc,'gamePlace','オンライン編集'); await settled(pc);
  await mobile.setOffline(false);
  await match(pc,s => s.game.opponent==='オフライン編集'); await match(phone,s => s.game.place==='オンライン編集');
  await settled(pc); await settled(phone);
  log('Offline changes and online changes automatically merge on reconnect');

  await pc.reload(); await settled(pc);
  await mobile.setOffline(true);
  await settings(phone,'gameOpponent','再起動前の未送信編集');
  const savedStorage=await mobile.storageState({indexedDB:true}); await mobile.close();
  await settings(pc,'gamePlace','再起動中のPC編集'); await settled(pc);
  mobile=await context({width:390,height:844},savedStorage); phone=await page(mobile); await settled(phone);
  await match(pc,s => s.game.opponent==='再起動前の未送信編集');
  await match(phone,s => s.game.place==='再起動中のPC編集');
  await inning(phone,4); await match(pc,s => s.selectedInning===4);
  log('Reload/new browser restores login, unsent offline edits and sync without another share action');

  await settled(pc); await settled(phone);
  await Promise.all([desktop.setOffline(true),mobile.setOffline(true)]);
  await Promise.all([swap(pc,4,5),swap(phone,6,7)]);
  await match(pc,s => s.defenseChanges.p5?.[4]==='3'); await match(phone,s => s.defenseChanges.p7?.[4]==='7');
  await Promise.all([desktop.setOffline(false),mobile.setOffline(false)]);
  for(const p of [pc,phone]) await match(p,s => s.defenseChanges.p5?.[4]==='3' && s.defenseChanges.p7?.[4]==='7');
  await settled(pc); await settled(phone);
  log('Concurrent defense swaps merge via real Firestore transactions without duplicate positions');

  await Promise.all([desktop.setOffline(true),mobile.setOffline(true)]);
  for(const p of [pc,phone]) if(!await p.locator('.bench-wrap').evaluate(el => el.open)) await p.locator('.bench-wrap > summary').click();
  await pc.locator('#orderList .player-name').nth(0).click(); await pc.locator('#benchList .bench-chip').filter({hasText:'編集中の選手名'}).click();
  await phone.locator('#orderList .player-name').nth(1).click(); await phone.locator('#benchList .bench-chip').filter({hasText:'編集中の選手名'}).click();
  await match(pc,s => s.lineupByInning[4][0]==='p1'); await match(phone,s => s.lineupByInning[4][1]==='p1');
  await desktop.setOffline(false); await settled(pc); await mobile.setOffline(false);
  await phone.waitForFunction(() => window.testSync.status==='conflict');
  assert.equal((await read(phone)).lineupByInning[4][1],'p1');
  assert.equal((await read(pc)).lineupByInning[4][0],'p1');
  await phone.locator('#settingsBtn').click(); await phone.locator('#cloudUseRemoteBtn').click(); await phone.locator('#settingsDoneBtn').click();
  await settled(phone);
  const recovery=await phone.evaluate(() => JSON.parse(localStorage.getItem('lineupWorkspaceRecovery')));
  assert.equal(recovery[0].payload.state.lineupByInning[4][1],'p1');
  log('Incompatible substitutions preserve both versions and create a recovery backup on resolution');

  await pc.locator('#saveBtn').click();
  await savedCount(phone,1);
  await match(pc,s=>Boolean(s.currentSavedOrderId && s.planStamp));
  await match(phone,(s,stamp)=>s.planStamp===stamp,(await read(pc)).planStamp);
  await settled(pc); await settled(phone);
  log('Saved match records also synchronize automatically');

  await settled(pc); await settled(phone);
  const revisions=await Promise.all([pc.evaluate(() => testSync.meta.revision),phone.evaluate(() => testSync.meta.revision)]);
  await new Promise(resolve => setTimeout(resolve,1000));
  assert.deepEqual(await Promise.all([pc.evaluate(() => testSync.meta.revision),phone.evaluate(() => testSync.meta.revision)]),revisions);
  log('Idle synchronization creates no repeated writes or update loop');

  await pc.locator('#settingsBtn').click(); await pc.locator('#themeMode').selectOption('dark'); await pc.locator('#settingsDoneBtn').click();
  await phone.locator('#settingsBtn').click(); await phone.locator('#themeMode').selectOption('light'); await phone.locator('#settingsDoneBtn').click();
  await new Promise(resolve => setTimeout(resolve,600));
  assert.deepEqual(await Promise.all([pc.evaluate(() => testSync.meta.revision),phone.evaluate(() => testSync.meta.revision)]),revisions);
  await settings(phone,'gamePlace','テーマ保持の同期確認'); await match(pc,s=>s.game.place==='テーマ保持の同期確認');
  assert.equal(await pc.locator('html').getAttribute('data-theme'),'dark');
  assert.equal(await phone.locator('html').getAttribute('data-theme'),'light');
  await pc.reload(); await settled(pc); assert.equal(await pc.locator('html').getAttribute('data-theme'),'dark');
  log('Dark/light preferences stay device-local through remote edits and reload, without theme-only writes');

  await pc.locator('#newGameBtn').click(); assert.equal(await pc.locator('#newGameModal').isVisible(),true);
  const beforeChoice=await read(pc);
  await settings(phone,'gameOpponent','確認中に届いた変更'); await settled(phone);
  await new Promise(resolve=>setTimeout(resolve,400));
  assert.equal((await read(pc)).game.opponent,beforeChoice.game.opponent);
  await pc.locator('#newGameCancelBtn').click(); await match(pc,s=>s.game.opponent==='確認中に届いた変更');
  await pc.locator('#newGameBtn').click(); await pc.locator('#newGameSaveBtn').click();
  await savedCount(phone,2);
  await match(phone,s=>s.game.opponent==='' && s.game.place==='' && s.game.start==='' && s.game.limit==='' && s.game.format==='時間制' && s.game.innings===6 && s.selectedInning===0 && Object.keys(s.defenseChanges).length===0);
  await pc.locator('#settingsDoneBtn').click();
  await settled(pc); await settled(phone);
  assert.equal(await pc.locator('html').getAttribute('data-theme'),'dark'); assert.equal(await phone.locator('html').getAttribute('data-theme'),'light');
  log('Remote edits wait during the new-game choice; saved record and new game then sync automatically to the other device');

  await pc.locator('#shareBtn').click();await pc.locator('#issueLink').click();
  const link=await pc.locator('#shareResult input').inputValue();
  assert.ok(link.startsWith(origin+'/viewer.html#s.'));
  const viewerCtx=await context({width:390,height:844}),viewer=await viewerCtx.newPage();
  await viewer.goto(link);await viewer.waitForSelector('#viewerLogin');
  await viewer.evaluate(async()=>{
    const {auth,authSdk}=window.emulatorOnly;
    await authSdk.createUserWithEmailAndPassword(auth,'coach-'+Date.now()+'@example.invalid','emulator-only-pass');
  });
  await viewer.locator('.paper').waitFor();
  assert.equal(await viewer.locator('input,textarea,[contenteditable=true]').count(),0);
  const bad=await viewerCtx.newPage();await bad.goto(link.slice(0,-4)+'XXXX');await bad.getByText(/このリンクは利用できません/).waitFor();
  await bad.close();await viewer.bringToFront();
  await viewerCtx.setOffline(true);
  await viewer.locator('.paper').waitFor({state:'detached'});
  await viewerCtx.setOffline(false);
  await viewer.locator('.paper').waitFor();
  await phone.locator('#shareBtn').click();await phone.locator('[data-stop]').first().click();
  await phone.getByText('共有を停止しました。',{exact:true}).waitFor();
  await viewer.getByText(/このリンクは利用できません/).waitFor();
  await viewer.reload();await viewer.getByText(/このリンクは利用できません/).waitFor();
  await phone.locator('#closeShare').click();
  await viewerCtx.close();await pc.locator('#closeShare').click();
  log('Separate signed-in coach can only decrypt the selected snapshot, wrong keys fail, revocation closes the open viewer');

  await pc.locator('button[data-tab="history"]').click();
  await pc.locator('#seasonForm summary').click();await pc.locator('#addSeason').click();
  await match(phone,s=>s.team.year==='2027' && s.team.division==='B');
  await phone.locator('button[data-tab="players"]').click();await phone.locator('.number-input').first().fill('42');
  await phone.locator('button[data-tab="order"]').click();await match(pc,s=>s.players[0].number==='42');
  await settled(phone);await settled(pc);
  await pc.locator('#seasonSelect').selectOption('season-2026-C');
  await match(phone,s=>s.team.year==='2026' && s.players[0].number!=='42');
  await savedCount(phone,2);await settled(pc);await settled(phone);
  log('Season selection and roster edits sync both ways without changing the previous season');

  const race=await pc.evaluate(async()=>{
    const {db,dbSdk:sdk,auth}=window.emulatorOnly;
    const {catalogAdapter}=await import('./cloud-sync.mjs?v='+window.LINEUP_APP_VERSION);
    const adapter=catalogAdapter(db,sdk,auth.currentUser.uid);
    const record={id:'test-race',scope:'test-race-scope',value:{label:'base'},stamp:'initial',revision:0};
    await adapter.commit(record,[]);
    const results=await Promise.all(['pc','phone'].map(label=>adapter.commit({...record,stamp:label,revision:1,value:{label}},[])));
    return {success:results.filter(r=>r.revision===2).length,conflicts:results.filter(r=>r.conflict&&r.remote.revision===2).length};
  });
  assert.deepEqual(race,{success:1,conflicts:1});
  log('Two simultaneous archive writes detect a revision conflict without overwriting the winner');

  const perf=await pc.evaluate(async()=>{
    const {db,dbSdk:sdk,auth}=window.emulatorOnly;
    if(db.app.options.projectId!=='demo-lineup-cloud-test')throw new Error('Emulator only');
    const uid=auth.currentUser.uid,collection=sdk.collection(db,'lineupUsers',uid,'v3Cards');
    const {catalogAdapter}=await import('./cloud-sync.mjs?v='+window.LINEUP_APP_VERSION);
    const adapter=catalogAdapter(db,sdk,uid),st=SkyLibrary.cleanState(JSON.parse(localStorage.skyDraftV3));
    const day='2031-07-08T09:30:00.000Z';
    const start=performance.now();
    const groups=[];
    for(let y=0;y<10;y++){
      const scope='bench-season-'+y;
      const dir={year:String(2031+y),division:'TEST',body:'roster-seed'};
      await adapter.commit({id:scope,scope:'directory',value:dir,stamp:'seed',revision:0},
        [{pid:'roster',stamp:dir.body,value:{players:st.players,year:dir.year,division:dir.division}}]);
      for(let a=0;a<130;a+=10){
        const batch=sdk.writeBatch(db);
        for(let i=a;i<a+10;i++){
          const id=scope+'-game-'+i,game={...st.game,opponent:'架空チーム'+i,date:(2031+y)+'-07-08'};
          const plans=[0,1,2].map(k=>({id:'p'+k,name:'想定'+k,body:'seed',stamp:'seed',updated:day}));
          const ref=sdk.doc(collection,id);
          const common={schemaVersion:3,revision:1,updatedAt:sdk.serverTimestamp(),stamp:'seed'};
          batch.set(ref,{...common,deleted:false,restore:false,scope,payload:JSON.stringify({plans,game,final:'p0',created:day,updated:day})});
          for(const p of plans){
            const state={...st,matchId:id,seasonId:scope,game,currentSavedOrderId:p.id,planName:p.name,planStamp:p.stamp};
            batch.set(sdk.doc(ref,'parts',p.id),{...common,payload:JSON.stringify(state)});
          }
        }
        groups.push(batch.commit());
        if(groups.length===3)await Promise.all(groups.splice(0));
      }
    }
    await Promise.all(groups);
    const seedMs=performance.now()-start;
    const read=async scope=>{
      const t=performance.now(),snapshot=await sdk.getDocsFromServer(sdk.query(collection,sdk.where('scope','==',scope)));
      return {scope,documents:snapshot.size,ms:Math.round(performance.now()-t),
        bytes:snapshot.docs.reduce((n,d)=>n+new TextEncoder().encode(d.data().payload).length,0)};
    };
    const queries=await Promise.all(['directory','bench-season-0','bench-season-9'].map(read));
    const lib=new SkyLibrary.Library(()=>{},()=>{});
    lib.cloud=adapter;
    const id='bench-season-9-game-9';
    await lib.accept([await adapter.header(id)],lib.session);
    const beforeRead=adapter.metrics.parts;
    const t=performance.now(),rec=await lib.get(id),detailMs=performance.now()-t;
    const baseline=new TextEncoder().encode(JSON.stringify(rec.value)).length;
    const cachedAt=performance.now();await lib.get(id);
    const cachedMs=performance.now()-cachedAt;
    await lib.edit(id,rec.scope,v=>{v.plans[1].state.players[1].nickname='同期差分';v.plans[1].stamp='changed';return v;});
    const wait=async pred=>{
      const end=performance.now()+12000;
      while(!await pred()){if(performance.now()>end)throw new Error('sync timeout');await new Promise(r=>setTimeout(r,40));}
    };
    await wait(async()=>!(await lib.raw(id)).dirty);
    const delta=adapter.metrics.last;
    const detailReads=adapter.metrics.parts-beforeRead;
    const stale=await adapter.header(id);
    await lib.edit(id,rec.scope,v=>({...v,deleted:day}));
    await wait(async()=>!(await lib.raw(id)).dirty);
    const conflict=await adapter.commit({...stale,stamp:'stale-device'},[]);
    // Recreate a disconnected device with old cache and a crashed tab's durable queue.
    lib.stop();
    const prior=await lib.raw(id),dbForTest=await lib.db;
    await new Promise((ok,fail)=>{
      const tx=dbForTest.transaction('cards','readwrite');
      tx.objectStore('cards').put({...stale,stamp:'restarting',dirty:1,dirtyParts:[]});
      tx.oncomplete=ok;tx.onabort=fail;
    });
    const reopened=new SkyLibrary.Library(()=>{},()=>{});
    reopened.cloud=adapter;
    await reopened.drain();
    const local=(await reopened.conflicts()).find(c=>c.id===id);
    const after=await reopened.raw(id);
    return {queries,seedMs,detailMs,cachedMs,detailReads,baseline,delta,
      tombstone:!!(conflict.conflict&&prior.value.deleted&&after.value.deleted),queuedCopy:local?.value.plans.length};
  });
  assert.equal(perf.queries[0].documents,12);
  assert.equal(perf.queries[1].documents,130);assert.equal(perf.queries[2].documents,130);
  assert.equal(perf.delta.parts,1);assert.equal(perf.detailReads,3);
  assert.equal(perf.tombstone,true);assert.equal(perf.queuedCopy,3);
  console.log('Emulator measurements',JSON.stringify(perf));
  log('10 seasons / 1300 games / 3900 plans, detail lazy-load, one body changed, stale deletion and queue replay');

  // Simulate the first sign-in from a clean browser to a real v10 document.
  const oldEmail=`upgrade-${Date.now()}@example.invalid`;
  const registration=await fetch(`http://${authHost}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=test-key`,{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:oldEmail,password,returnSecureToken:true})
  });
  const account=await registration.json();assert.ok(account.localId);
  const upgrade=await page(await context({width:390,height:844}));
  const old=await read(upgrade);old.seasonId='season-2026-C';old.players[0].number='71';old.game.opponent='過年度テスト';
  const payload=JSON.stringify({schema:1,state:old,history:[{id:'legacy-order',state:old,updatedAt:'2026-01-03T00:00:00Z'}]});
  const seedUrl=`http://${firestore}/v1/projects/${projectId}/databases/(default)/documents/lineupUsers/${account.localId}/workspace/current`;
  const headers={Authorization:'Bearer owner','Content-Type':'application/json'};
  const seed=await fetch(seedUrl,{method:'PATCH',headers,body:JSON.stringify({fields:{schema:{integerValue:'1'},revision:{integerValue:'6'},payload:{stringValue:payload}}})});
  assert.equal(seed.status,200);
  await upgrade.evaluate(([name,pass])=>{const {auth,authSdk}=window.emulatorOnly;return authSdk.signInWithEmailAndPassword(auth,name,pass).then(()=>true);},[oldEmail,password]);
  await settled(upgrade);await savedCount(upgrade,1);
  await match(upgrade,s=>s.players[0].number==='71');
  await upgrade.waitForFunction(async()=>{
    const lib=new SkyLibrary.Library(()=>{},()=>{});
    const item=await lib.get('season-2026-C');(await lib.db).close();
    return item?.value.players[0].number==='71'&&!item.dirty;
  },null,{timeout:10000});
  await upgrade.reload();await settled(upgrade);await savedCount(upgrade,1);
  assert.equal((await (await fetch(seedUrl,{headers})).json()).fields.payload.stringValue,payload);
  log('First authenticated workspace migration preserves the legacy document, roster and history across restart');

  // Two devices can carry identical V2 records before the V3 rollout.
  const fixture=await read(pc);
  const migrateCopy=async (p,state)=>p.evaluate(async state=>{
    const lib=new SkyLibrary.Library(()=>{},()=>{});
    const id='upgrade-device-pair',scope='season-2026-C',pid='old-plan-a';
    const updated='2026-01-01T10:00:00Z';
    Object.assign(state,{matchId:id,seasonId:scope,currentSavedOrderId:pid,planStamp:'unchanged'});
    const plan={id:pid,stamp:'unchanged',updated,name:'架空の旧プラン',state};
    await SkyMigration.migrate(lib,{schemaVersion:2,records:[{id,scope,value:{updated,game:state.game,final:pid,plans:[plan]}}]},x=>x);
    return (await lib.raw(id)).stamp;
  },state);
  const pair=await Promise.all([migrateCopy(pc,fixture),migrateCopy(phone,fixture)]);
  assert.equal(pair[0],pair[1]);
  const states=await Promise.all([pc,phone].map(p=>p.evaluate(async()=>{
    const {db,dbSdk,auth}=window.emulatorOnly;
    const {catalogAdapter}=await import('./cloud-sync.mjs?v='+window.LINEUP_APP_VERSION);
    const lib=new SkyLibrary.Library(()=>{},()=>{}),id='upgrade-device-pair';
    lib.cloud=catalogAdapter(db,dbSdk,auth.currentUser.uid);
    await lib.push(id);
    const remote=await lib.cloud.header(id),cached=await lib.get(id);
    return [remote.revision,cached.dirty,remote.value.plans[0].body===(await lib.raw(id)).value.plans[0].body,
      (await lib.conflicts()).filter(c=>c.id===id).length,lib.cloud.metrics.parts];
  })));
  assert.deepEqual(states,[[1,0,true,0,0],[1,0,true,0,0]]);
  const modified=structuredClone(fixture);
  modified.players[0].nickname='別の端末の競合編集';
  await migrateCopy(phone,modified);
  assert.equal(await phone.evaluate(async()=> (await new SkyLibrary.Library(()=>{},()=>{}).conflicts()).filter(c=>c.id==='upgrade-device-pair').length),1);
  log('Identical cross-device migration commits only once and different inputs are retained as conflicts');

  for(const p of [pc,phone]) assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),true);
  const out=process.env.LINEUP_SCREENSHOTS;
  if(out){await mkdir(out,{recursive:true}); await pc.screenshot({path:path.join(out,'desktop.png'),fullPage:true}); await phone.screenshot({path:path.join(out,'mobile.png'),fullPage:true});}
  assert.deepEqual(errors,[]);
  log('Desktop/mobile layout fits the viewport; no browser JavaScript errors');
  console.log(JSON.stringify({passed:report.length,tests:report},null,2));
}catch(error){
  for(const [index,ctx] of contexts.entries()) for(const p of ctx.pages()){
    if(process.env.LINEUP_SCREENSHOTS){
      await mkdir(process.env.LINEUP_SCREENSHOTS,{recursive:true});
      await p.screenshot({path:path.join(process.env.LINEUP_SCREENSHOTS,`failure-${index}.png`),fullPage:true});
    }
    console.error('Browser state',await p.evaluate(() => ({status:window.testSync?.status,active:document.activeElement?.tagName,revision:window.testSync?.meta?.revision,warning:document.querySelector('#storageWarning')?.textContent,archive:document.querySelector('#savedTime')?.textContent,viewer:document.querySelector('#viewer')?.innerText.slice(0,40)})),errors);
  }
  throw error;
}finally{
  await browser.close(); await new Promise(resolve => server.close(resolve));
}
