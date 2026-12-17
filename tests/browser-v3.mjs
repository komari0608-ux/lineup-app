import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {preview} from './preview.mjs';
const {chromium,webkit,devices}=createRequire(import.meta.url)(process.env.LINEUP_PLAYWRIGHT||'playwright');
const {server,url}=await preview();
const errors=[];
async function session(browser,options){
  const ctx=await browser.newContext({...options,reducedMotion:'reduce',acceptDownloads:true});
  await ctx.route('https://**/*',r=>r.abort());
  await ctx.addInitScript(()=>sessionStorage.lineupSplashSeen='1');
  const p=await ctx.newPage();
  p.setDefaultTimeout(7000);p.on('pageerror',e=>errors.push(e.message));
  p.on('dialog',d=>d.accept());
  await p.goto(url);await p.waitForFunction(()=>!!document.querySelector('#seasonSelect option'));
  return p;
}
async function offlineRestart(browser){
  const p=await session(browser,{viewport:{width:390,height:844}});
  await p.waitForFunction(()=>navigator.serviceWorker.controller);
  await p.locator('#settingsBtn').click();await p.locator('#gameOpponent').fill('通信断の架空相手');await p.locator('#settingsDoneBtn').click();
  await p.context().setOffline(true);await p.reload({waitUntil:'domcontentloaded'});
  await p.locator('#saveBtn').click();
  await p.waitForFunction(()=>!!JSON.parse(localStorage.skyDraftV3).planStamp);
  await p.reload({waitUntil:'domcontentloaded'});
  await p.locator('button[data-tab="history"]').click();
  await p.locator('.history-summary').filter({hasText:'通信断の架空相手'}).waitFor();
  const dirty=await p.evaluate(async()=>{
    const lib=new SkyLibrary.Library(()=>{},()=>{});
    const list=await lib.list('season-2026-C');
    return list.map(r=>r.dirty);
  });
  assert.deepEqual(dirty,[1]);
  await p.context().setOffline(false);await p.context().close();
  console.log('PASS offline reload, save and reload again with durable dirty flag');
}
async function interruptedUpload(browser){
  const p=await session(browser,{viewport:{width:390,height:844}});
  await p.evaluate(async()=>{
    // Stop right after the mock transport starts, before it can return an acknowledgement.
    const lib=new SkyLibrary.Library(()=>{},()=>{});
    lib.cloud={commit(){window.postStarted=true;return new Promise(()=>{});}};
    const state=SkyLibrary.cleanState(JSON.parse(localStorage.skyDraftV3));
    await lib.edit('closed','season-2026-C',()=>({game:state.game,updated:'2030-01-01',final:'a',
      plans:[{id:'a',stamp:'initial',name:'中断試験',updated:'2030-01-01',state}]}));
  });
  await p.waitForFunction(()=>window.postStarted);
  const context=p.context();await p.close();
  const reopened=await context.newPage();await reopened.goto(url);
  await reopened.waitForFunction(()=>!!document.querySelector('#seasonSelect option'));
  const result=await reopened.evaluate(async()=>{
    const lib=new SkyLibrary.Library(()=>{},()=>{});
    const before=await lib.raw('closed');
    const sent=[];
    lib.cloud={commit:async(card,parts)=>{
      sent.push([card.id,parts.length]);
      return {revision:card.revision+1};
    }};
    await lib.drain();await lib.drain();
    const after=await lib.raw('closed');
    const broken={id:'uncached',scope:before.scope,stamp:'remote',value:before.value,revision:2};
    await lib.accept([broken],lib.session);
    lib.stop();
    const omitted=[];
    const records=await lib.backup(omitted);
    return {before:before.dirty,after:after.dirty,sent:sent.filter(([key])=>key==='closed'),omitted,ids:records.map(r=>r.id)};
  });
  assert.equal(result.before,1);assert.equal(result.after,0);assert.deepEqual(result.sent,[['closed',1]]);
  assert.deepEqual(result.omitted,['uncached']);assert.ok(result.ids.includes('closed'));
  console.log('PASS tab close during upload, durable retry, one acknowledgement, incomplete cache reported');
  await context.close();
}
async function migration(browser){
  const p=await session(browser,{viewport:{width:390,height:844}});
  const part=await p.evaluate(async()=>{
    const base=SkyLibrary.cleanState(JSON.parse(localStorage.skyDraftV3));
    const history=Array.from({length:51},(_,i)=>({id:'v10plan'+i,updatedAt:'2026-04-01T00:00:00Z',state:{...base,game:{...base.game,opponent:'旧形式の架空相手'+i}}}));
    const input={schemaVersion:1,history};
    const lib=new SkyLibrary.Library(()=>{},()=>{});
    try{await SkyMigration.migrate(lib,input,x=>x,stat=>{if(stat.created===19)throw Error('interrupt');});}
    catch(e){if(e.message!=='interrupt')throw e;}
    return (await lib.list('unclassified')).length;
  });
  assert.equal(part,19);
  await p.reload();
  const result=await p.evaluate(async()=>{
    const lib=new SkyLibrary.Library(()=>{},()=>{});
    const db=await lib.db;
    const key=await new Promise(ok=>{const r=db.transaction('meta').objectStore('meta').getAllKeys();r.onsuccess=()=>ok(r.result.find(k=>k.startsWith('before-')));});
    const input=await lib.raw(key,'meta');
    const second=await SkyMigration.migrate(lib,input,x=>x);
    const third=await SkyMigration.migrate(lib,input,x=>x);
    const rows=await lib.list('unclassified'),recovered=[];
    for(const r of rows){
      const {value}=await lib.get(r.id);
      if(!value.unclassified)throw Error('misclassified');
      recovered.push(value.plans[0].id+value.game.opponent);
    }
    const compare=input.history.map(x=>x.id+x.state.game.opponent).sort();
    const old=await new Promise((ok,fail)=>{
      const req=indexedDB.open('sky-sharks-library-v2',1);
      req.onupgradeneeded=()=>{req.result.createObjectStore('items',{keyPath:'id'});req.result.createObjectStore('meta');};
      req.onerror=()=>fail(req.error);req.onsuccess=()=>ok(req.result);
    });
    const st=input.history[0].state;
    const d={id:'old-year',scope:'directory',value:{year:'2024',division:'B',players:st.players,retired:[],team:st.team}};
    const m={id:'old-match',scope:d.id,value:{game:st.game,updated:'2024-01-01',final:'old-plan',plans:[
      {id:'old-plan',state:{...st,seasonId:d.id,matchId:'old-match'},name:'旧形式の案',stamp:'v2',updated:'2024-01-01'}]}};
    const tx=old.transaction('items','readwrite');
    tx.objectStore('items').put(d);tx.objectStore('items').put(m);
    await new Promise(ok=>{tx.oncomplete=ok;});old.close();
    const v2=await SkyMigration.readV2();
    const imported=await SkyMigration.migrate(lib,{...v2,schemaVersion:2},x=>x);
    const repeated=await SkyMigration.migrate(lib,{...v2,schemaVersion:2},x=>x);
    const detail=await lib.get(m.id);
    const oldSame=JSON.stringify(v2)===JSON.stringify(await SkyMigration.readV2());
    return {second,third,correct:JSON.stringify(compare)===JSON.stringify(recovered.sort()),count:rows.length,oldSame,
      newCount:imported.created,repeat:repeated.skipped,adoption:detail.value.final,planId:detail.value.plans[0].id};
  });
  assert.equal(result.second.created,32);assert.equal(result.third.skipped,51);
  assert.equal(result.count,51);assert.ok(result.correct&&result.oldSame);assert.equal(result.repeat,2);
  assert.equal(result.newCount,2);assert.equal(result.planId,'old-plan');assert.equal(result.adoption,'old-plan');
  console.log('PASS migration 19/51 interrupted, 32 resumed, 51 verified, 0 duplicates, 0 losses, V2 IDs and source preserved');
  await p.context().close();
}
async function feature(browser,options,label){
  const p=await session(browser,options);
  const $=q=>p.locator(q);
  const tab=key=>$('button[data-tab="'+key+'"]').click();
  const state=()=>p.evaluate(()=>JSON.parse(localStorage.skyDraftV3));
  const save=async()=>{
    const before=(await state()).planStamp;
    await $('#saveBtn').click();
    if(before)await $('#saveOverwriteBtn').click();
    await p.waitForFunction(stamp=>(JSON.parse(localStorage.skyDraftV3).planStamp||null)!==stamp, before||null);
  };
  await $('#settingsBtn').click();await $('#gameNumber').fill('2');await $('#gameOpponent').fill('架空の相手');
  await $('#settingsDoneBtn').click();await save();
  const id=(await state()).matchId;
  await $('#settingsBtn').click();await $('#gameOpponent').fill('対戦相手の訂正');await $('#settingsDoneBtn').click();await save();
  assert.equal((await state()).matchId,id);
  await tab('history');
  await $('.history-summary').filter({hasText:'第2試合'}).click();
  await $('[data-action=adopt]').click();
  const dl=p.waitForEvent('download');
  await $('[data-action=exportAdopted]').click();
  const exported=JSON.parse(await readFile(await (await dl).path(),'utf8'));
  assert.equal(exported.matchId,id);assert.equal(exported.players.length,10);assert.equal(exported.innings.length,6);
  assert.equal(exported.players[0].scorePlayerId,null);assert.equal(exported.game.opponent,'対戦相手の訂正');
  await $('[data-action=deleteMatch]').click();await $('.history-empty').waitFor();
  await $('#trashBtn').click();await $('.history-summary').click();await $('[data-action=restoreMatch]').click();
  await $('.history-empty').waitFor();await $('#trashBtn').click();
  await $('.history-summary').filter({hasText:'確定'}).waitFor();
  await $('#seasonForm summary').click();await $('#seasonLabel').fill('新年度');await $('#seasonName').fill('架空のチーム名');
  await $('#seasonStart').fill('2027-02-01');await $('#addSeason').click();
  await p.waitForFunction(()=>JSON.parse(localStorage.skyDraftV3).team.year==='2027');
  await $('#editSeason').click();
  assert.equal(await $('#seasonStart').inputValue(),'2027-02-01');assert.equal(await $('#seasonName').inputValue(),'架空のチーム名');
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth&&document.querySelector('.form-grid').scrollWidth<=document.querySelector('.form-grid').clientWidth+1));
  if(process.env.LINEUP_SCREENSHOTS)await p.screenshot({path:path.join(process.env.LINEUP_SCREENSHOTS,label+'-season.png')});
  await $('#removeSeason').click();
  await $('#seasonTools details').filter({hasText:'削除した年度'}).locator('summary').click();
  await $('[data-season-restore]').click();
  await p.waitForFunction(()=>document.querySelector('#seasonSelect').options.length===2);
  const restored=await p.evaluate(async()=>{
    const lib=new SkyLibrary.Library(()=>{},()=>{});
    const rows=await lib.list('season-2026-C');
    return {count:rows.length,id:rows[0].id};
  });
  assert.deepEqual(restored,{count:1,id});
  console.log('PASS '+label+' stable ID, game number, JSON, soft-delete and restore, named season, custom start, archive and restore');
  await p.context().close();
}
try{
  for(const type of [chromium,webkit]){
    const browser=await type.launch({headless:true,...(type===chromium&&process.env.LINEUP_BROWSER?{executablePath:process.env.LINEUP_BROWSER}:{})});
    try{
      if(type===chromium){await migration(browser);await offlineRestart(browser);await interruptedUpload(browser);}
      await feature(browser,type===chromium?{viewport:{width:1440,height:940}}:devices['iPhone 13'],type.name());
    }finally{await browser.close();}
  }
  assert.deepEqual(errors,[]);
}finally{server.close();}
