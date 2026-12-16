import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import os from 'node:os';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {preview} from './preview.mjs';
const {chromium}=createRequire(import.meta.url)(process.env.LINEUP_PLAYWRIGHT||'playwright');
const browser=await chromium.launch({headless:true,...(process.env.LINEUP_BROWSER?{executablePath:process.env.LINEUP_BROWSER}:{})});
const {server,url}=await preview();
try{
  const ctx=await browser.newContext({viewport:{width:390,height:844},reducedMotion:'reduce'});
  await ctx.route('https://**/*',r=>r.abort());
  await ctx.addInitScript(()=>{sessionStorage.lineupSplashSeen='1';});
  const page=await ctx.newPage();
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(url);
  await page.waitForFunction(()=>!!document.querySelector('#seasonSelect option')&&window.seedFixtures!==undefined);
  // Use just the previous IndexedDB implementation and the same synthetic data.
  // The baseline HTML and roster are deliberately never loaded.
  const old=execFileSync('git',['show','ebe8b2de6238ae5d843eb8402b5de55e8195abc7:library.js'],
    {encoding:'utf8',cwd:fileURLToPath(new URL('../',import.meta.url))});
  await page.addScriptTag({content:old.replace('window.SkyLibrary=', 'window.LegacyLibrary=')});
  const result=await page.evaluate(async()=>{
    const summarize=times=>{times.sort((a,b)=>a-b);return {n:times.length,p50:times[Math.floor(times.length/2)],p95:times[Math.floor(times.length*.95)],max:times.at(-1)};};
    const {times,...data}=await window.seedFixtures();
    const lib=new SkyLibrary.Library(()=>{},()=>{});
    const started=performance.now();
    const [dir,list]=await Promise.all([lib.list('directory'),lib.list('season-2026-C')]);
    const listMs=performance.now()-started;
    const cached=[],edits=[];
    for(const row of list){
      let t=performance.now();
      await lib.get(row.id);
      cached.push(performance.now()-t);
      t=performance.now();
      await lib.edit(row.id,row.scope,v=>{v.plans[0].state.players[1].nickname='架空の選手乙';v.plans[0].stamp='update';return v;});
      edits.push(performance.now()-t);
    }
    const t=performance.now();
    const records=await lib.backup();
    const backupMs=performance.now()-t;
    const estimate=new TextEncoder().encode(JSON.stringify(records)).length;
    const v2=new LegacyLibrary.Library(()=>{},()=>{}),oldWrites=[],oldCached=[],oldEdits=[];
    const season=records.filter(r=>r.scope==='season-2026-C');
    let oldBytes=0,headerBytes=0;
    for(const r of season){
      oldBytes+=new TextEncoder().encode(JSON.stringify(r.value)).length;
      headerBytes+=new TextEncoder().encode(JSON.stringify((await lib.raw(r.id)).value)).length;
      const start=performance.now();
      await v2.edit(r.id,r.scope,()=>r.value);
      oldWrites.push(performance.now()-start);
    }
    const queryStart=performance.now();await v2.list('season-2026-C');
    const oldListMs=performance.now()-queryStart;
    for(const row of season){
      let t=performance.now();
      await v2.get(row.id);
      oldCached.push(performance.now()-t);
      t=performance.now();
      await v2.edit(row.id,row.scope,v=>{v.plans[0].state.players[1].nickname='架空の選手丙';v.plans[0].stamp='updated';return v;});
      oldEdits.push(performance.now()-t);
    }
    const baseline={n:season.length,oldBytes,headerBytes,initial:summarize(oldWrites),cached:summarize(oldCached),edits:summarize(oldEdits),oldListMs};
    const sample=records.find(r=>r.scope!=='directory');
    const wide=structuredClone(sample.value);
    for(const p of wide.plans)p.state.longNote='日'.repeat(96000);
    const bytes=new TextEncoder().encode(JSON.stringify(wide)).length;
    await lib.edit('wide',sample.scope,()=>wide);
    const readBack=await lib.get('wide');
    return {...data,baseline,seasons:dir.length,matches:list.length,listMs,initial:summarize(times),cached:summarize(cached),edits:summarize(edits),
      records:records.length,planCount:records.reduce((n,r)=>n+(r.value.plans?.length||0),0),
      backupMs,estimate,bytes,readBytes:new TextEncoder().encode(JSON.stringify(readBack.value)).length,
      noBodies:list.every(c=>c.plans.every(p=>!p.state))};
  });
  assert.deepEqual(result.counts,[50,51,129,130,131,390,1300].map(n=>[n,n]));
  assert.equal(result.seasons,10);assert.equal(result.matches,130);assert.equal(result.records,1310);
  assert.equal(result.planCount,3900);assert.ok(result.noBodies);
  assert.ok(result.bytes>850000);assert.equal(result.readBytes,result.bytes);
  const initial=performance.now();
  await page.reload();
  await page.locator('button[data-tab="history"]').click();
  await page.locator('.history-summary').first().waitFor();
  const firstVisibleMs=performance.now()-initial;
  assert.equal(await page.locator('.history-summary').count(),12);
  await page.locator('#historySearch').fill('架空チーム65');
  await page.waitForFunction(()=>document.querySelectorAll('.history-summary').length===2);
  await page.locator('.history-summary').first().click();
  const started=performance.now();
  await page.locator('[data-action="open"]').first().click();
  await page.locator('#orderList .player-name').first().waitFor();
  const openToVisibleMs=performance.now()-started;
  console.log('PERF',JSON.stringify({platform:os.platform(),cpu:os.cpus()[0].model,cores:os.cpus().length,ramGB:Math.round(os.totalmem()/2**30),browser:browser.version(),...result,firstVisibleMs,openToVisibleMs}));
  assert.deepEqual(errors,[]);
}finally{await browser.close();server.close();}
