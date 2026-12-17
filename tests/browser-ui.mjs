import {syntheticIndex} from './synthetic-index.mjs';
// Editor regression tests with isolated browser storage. No cloud writes.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile,mkdir} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.LINEUP_PLAYWRIGHT || 'playwright');
const root=fileURLToPath(new URL('../',import.meta.url));
const server=createServer(async(req,res) => {
  try{
    const name=new URL(req.url,'http://localhost').pathname.slice(1) || 'index.html';
    const file=path.resolve(root,name);
    if(!file.startsWith(root)) throw new Error('Invalid path');
    res.setHeader('Content-Type',name.endsWith('.html') ? 'text/html; charset=utf-8' : name.endsWith('js') ? 'text/javascript' : name.endsWith('.css')?'text/css':'application/octet-stream');
    res.setHeader('Cache-Control','no-store'); res.end(name==='index.html'?syntheticIndex(await readFile(file)):await readFile(file));
  }catch{res.writeHead(404);res.end();}
});
await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
const origin=`http://127.0.0.1:${server.address().port}`;
const browser=await chromium.launch({headless:true,...(process.env.LINEUP_BROWSER ? {executablePath:process.env.LINEUP_BROWSER} : {})});
const errors=[], report=[], storageKey='skyDraftV3';
const read=p => p.evaluate(key => JSON.parse(localStorage.getItem(key)),storageKey);
const records=p => p.evaluate(async()=> (await new SkyLibrary.Library(()=>{},()=>{}).backup()).filter(r=>r.scope!=='directory').flatMap(r=>r.value.plans));
const log=message => { report.push(message); console.log('PASS',message); };
async function theme(p,value){await p.locator('#settingsBtn').click(); await p.locator('#themeMode').selectOption(value); await p.locator('#settingsDoneBtn').click();}
async function edit(p,field,value){await p.locator('#settingsBtn').click(); await p.locator(`#${field}`).fill(value); await p.locator('#settingsDoneBtn').click();}
async function contrast(p,selectors){
  const results=await p.locator(selectors).evaluateAll(elements => {
    const rgb=text => (text.match(/[\d.]+/g) || []).map(Number);
    const blend=(fg,bg) => {const a=fg[3] ?? 1;return fg.slice(0,3).map((v,i)=>v*a+bg[i]*(1-a));};
    const background=el => {const c=rgb(getComputedStyle(el).backgroundColor);return blend(c,el.parentElement ? background(el.parentElement) : [255,255,255]);};
    const lum=c => c.map(v => v/255).map(v => v<=.04045 ? v/12.92 : ((v+.055)/1.055)**2.4).reduce((n,v,i)=>n+v*[.2126,.7152,.0722][i],0);
    return elements.filter(el => el.getClientRects().length && !el.disabled && getComputedStyle(el).visibility!=='hidden').map(el => {
      const bg=background(el),fg=blend(rgb(getComputedStyle(el).color),bg),a=lum(fg),b=lum(bg);
      return {element:el.id || el.className,ratio:(Math.max(a,b)+.05)/(Math.min(a,b)+.05)};
    });
  });
  assert.deepEqual(results.filter(item=>item.ratio<4.5),[],'Readable text contrast (4.5:1)');
}
try{
  for(const [label,viewport] of [['desktop',{width:1440,height:1000}],['mobile',{width:390,height:844}]]){
    const ctx=await browser.newContext({viewport,reducedMotion:'reduce',colorScheme:'light'});
    await ctx.route('https://fonts.googleapis.com/**',r=>r.fulfill({contentType:'text/css',body:''}));
    await ctx.addInitScript(()=>sessionStorage.setItem('lineupSplashSeen','1'));
    const p=await ctx.newPage(); p.on('pageerror',e=>errors.push(String(e)));
    await p.goto(origin);
    const base=await read(p);
    await p.locator('#newGameBtn').click();
    assert.equal(await p.locator('#newGameModal').isVisible(),false);
    assert.equal(await p.locator('#settingsModal').isVisible(),true);
    assert.equal(await p.locator('#settingsTitle').innerText(),'新規作成・試合設定');
    for(const field of ['gamePlace','gameOpponent','gameStart','gameLimit']) assert.equal(await p.locator(`#${field}`).inputValue(),'');
    assert.equal(await p.locator('#gameFormat').inputValue(),'時間制');
    assert.equal(await p.locator('#gameInnings').inputValue(),'6');
    await p.locator('#gameDateBtn').click(); await p.locator('.calendar-day').first().click();
    await p.locator('#gameStart').fill('09:35');
    await p.locator('#gamePlace').fill('前回の会場');
    await p.locator('#gameLimit').fill('95');
    await p.locator('#gameFormat').selectOption('公式戦');
    await p.locator('#gameInnings').selectOption('8');
    await p.locator('#gameOpponent').fill('保存テスト'); await p.locator('#settingsDoneBtn').click();
    const draft=await read(p);
    assert.ok(draft.game.date.endsWith('-01'));
    assert.equal(draft.game.start,'09:35'); assert.equal(draft.game.place,'前回の会場');
    assert.equal(draft.game.limit,'95'); assert.equal(draft.game.format,'公式戦'); assert.equal(draft.game.innings,8);
    await p.reload(); assert.deepEqual((await read(p)).game,draft.game);
    await p.locator('#newGameBtn').click(); assert.equal(await p.locator('#newGameModal').isVisible(),true);
    await p.keyboard.press('Shift+Tab'); assert.equal(await p.locator('#newGameCancelBtn').evaluate(el=>el===document.activeElement),true);
    await p.keyboard.press('Escape'); assert.deepEqual(await read(p),draft);
    log(`${label}: fresh new game opens settings; unsaved draft can cancel without changing data`);

    await p.locator('#newGameBtn').click(); await p.locator('#newGameSaveBtn').click();
    await p.locator('#settingsDoneBtn').waitFor({state:'visible'});
    let saved=await records(p); assert.equal(saved.length,1); assert.equal(saved[0].state.game.opponent,'保存テスト');
    assert.deepEqual(saved[0].state.game,draft.game);
    for(const field of ['gamePlace','gameOpponent','gameStart','gameLimit']) assert.equal(await p.locator(`#${field}`).inputValue(),'');
    assert.equal(await p.locator('#gameFormat').inputValue(),'時間制');
    assert.equal(await p.locator('#gameInnings').inputValue(),'6');
    assert.equal(await p.locator('.game-field-label:visible').count(),10);
    assert.equal(await p.locator('#gameNumber').inputValue(),'');
    if(process.env.LINEUP_SCREENSHOTS){
      await mkdir(process.env.LINEUP_SCREENSHOTS,{recursive:true});
      await p.screenshot({path:path.join(process.env.LINEUP_SCREENSHOTS,`${label}-new-settings.png`),animations:'disabled'});
    }
    assert.equal((await read(p)).game.opponent,''); assert.deepEqual((await read(p)).players,base.players);
    await p.locator('#settingsDoneBtn').click();
    await theme(p,'dark');
    await p.locator('[data-tab="history"]').click();
    await p.locator('.history-summary').first().click();
    await contrast(p,'.history-summary,.history-title,.history-meta,.history-actions button,.history-pos,.history-number-badge');
    await p.locator('[data-history-action="load"]').first().click();
    assert.equal(await p.locator('html').getAttribute('data-theme'),'dark');
    await p.getByRole('button',{name:'3回',exact:true}).click();
    await contrast(p,'#orderResetDefenseBtn,#newGameBtn,.inning-btn,.player-card,.pos-chip,.coach-cell,.coach-number-badge,#coachShareBtn');
    if(process.env.LINEUP_SCREENSHOTS){
      await mkdir(process.env.LINEUP_SCREENSHOTS,{recursive:true});
      await p.screenshot({path:path.join(process.env.LINEUP_SCREENSHOTS,`${label}-dark-inning.png`),fullPage:true});
    }
    await p.locator('#newGameBtn').click();
    assert.equal(await p.locator('#newGameModal').isVisible(),false);
    assert.equal((await records(p)).length,1);
    await p.locator('#settingsDoneBtn').click();
    log(`${label}: save-and-create keeps the record; unchanged saved game skips the prompt even after navigation/theme changes`);

    await p.locator('[data-tab="history"]').click(); await p.locator('.history-summary').first().click();
    await p.locator('[data-history-action="load"]').first().click();
    await p.getByRole('button',{name:'3回',exact:true}).click();
    await p.locator('#orderList .defense-card').nth(0).locator('.pos-chip').first().click();
    await p.locator('#orderList .defense-card').nth(1).locator('.pos-chip').first().click();
    await p.waitForFunction(key=>Object.keys(JSON.parse(localStorage.getItem(key)).defenseChanges).length>0,storageKey);
    await p.locator('#newGameBtn').click(); await p.locator('#newGameSaveBtn').click();
    await p.locator('#settingsDoneBtn').waitFor({state:'visible'});
    saved=await records(p); assert.equal(saved.length,1); assert.ok(Object.keys(saved[0].state.defenseChanges).length>0);
    assert.equal(Object.keys((await read(p)).defenseChanges).length,0);
    await p.locator('#settingsDoneBtn').click();
    log(`${label}: save-and-create updates the linked match and starts without its substitution history`);

    await edit(p,'gameOpponent','破棄する変更');
    const historyBefore=await records(p);
    await p.locator('#newGameBtn').click(); await contrast(p,'#newGameTitle,#newGameNote,#newGameSummary,.save-choice-actions button');
    await p.locator('#newGameDiscardBtn').click(); await p.locator('#settingsDoneBtn').click();
    assert.deepEqual(await records(p),historyBefore); assert.equal((await read(p)).game.opponent,'');
    await p.reload(); await p.locator('#newGameBtn').click();
    assert.equal(await p.locator('#newGameModal').isVisible(),false);
    await p.locator('#settingsDoneBtn').click();
    log(`${label}: discard creates no record; clean new draft stays clean after reload`);

    await edit(p,'gameOpponent','保存失敗でも残す');
    const protectedDraft=await read(p);
    await p.locator('#newGameBtn').click();
    await p.evaluate(()=>{window.originalPut=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=function(...args){if(this.name==='parts')throw new DOMException('full','QuotaExceededError');return window.originalPut.apply(this,args);};});
    await p.locator('#newGameSaveBtn').click();
    await p.locator('#newGameError').waitFor({state:'visible'}); assert.deepEqual(await read(p),protectedDraft);
    assert.deepEqual(await records(p),historyBefore);
    await p.evaluate(()=>{IDBObjectStore.prototype.put=window.originalPut;window.originalSetItem=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(key==='skyDraftV3') throw new DOMException('full','QuotaExceededError');return window.originalSetItem.call(this,key,value);};});
    await p.locator('#newGameDiscardBtn').click(); assert.deepEqual(await read(p),protectedDraft);
    await p.evaluate(()=>{Storage.prototype.setItem=window.originalSetItem;});
    await p.locator('#newGameCancelBtn').click();
    log(`${label}: simulated storage failures keep both current draft and saved records intact`);

    for(const tab of ['players','history','order']){
      await p.locator(`[data-tab="${tab}"]`).click();
      assert.equal(await p.locator('html').getAttribute('data-theme'),'dark');
      assert.equal(await p.locator('#newGameBtn').isVisible(),tab==='order');
      await contrast(p,'.nav-btn.active,.player-row input,.add-row button,.history-summary,.sync-status');
    }
    await p.locator('#settingsBtn').click(); await p.locator('#gameDateBtn').click();
    await contrast(p,'.settings-section h3,.setting-field,.game-field-label,select,input:not([type="hidden"]),.calendar-day,.calendar-nav,.settings-actions button,.sync-actions button');
    if(process.env.LINEUP_SCREENSHOTS){
      await mkdir(process.env.LINEUP_SCREENSHOTS,{recursive:true});
      await p.screenshot({path:path.join(process.env.LINEUP_SCREENSHOTS,`${label}-dark-settings.png`)});
    }
    await p.locator('#settingsDoneBtn').click();
    if(process.env.LINEUP_SCREENSHOTS) await p.screenshot({path:path.join(process.env.LINEUP_SCREENSHOTS,`${label}-dark-order.png`),fullPage:true});
    await p.reload(); assert.equal(await p.locator('html').getAttribute('data-theme'),'dark');
    await ctx.setOffline(true); await p.locator('[data-tab="players"]').click();
    assert.equal(await p.locator('html').getAttribute('data-theme'),'dark'); await ctx.setOffline(false);
    await theme(p,'light'); await p.reload(); assert.equal(await p.locator('html').getAttribute('data-theme'),'light');
    if(label==='mobile') await p.setViewportSize({width:320,height:740});
    await p.locator('[data-tab="order"]').click();
    assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    const box=await p.locator('#newGameBtn').boundingBox(); assert.ok(box.width<=52 && box.height>=44 && box.x>=0 && box.x+box.width<=(label==='mobile'?320:1440));
    assert.equal(await p.locator('#newGameBtn').innerText(),'新規');
    await p.locator('#settingsBtn').click();
    assert.equal(await p.locator('.gamebox').evaluate(el=>el.scrollWidth<=el.clientWidth),true);
    log(`${label}: dark contrast, every tab, reload/offline persistence and explicit Light switch pass; new button fits the viewport`);
    await ctx.close();
  }
  assert.deepEqual(errors,[]); console.log(JSON.stringify({passed:report.length,tests:report},null,2));
}finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
