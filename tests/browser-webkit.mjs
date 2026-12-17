import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { preview } from './preview.mjs';

const require=createRequire(import.meta.url);
const {webkit,devices}=require(process.env.LINEUP_PLAYWRIGHT||'playwright');
const browser=await webkit.launch({headless:true}),{server,url}=await preview();
const errors=[];
try{
  const ctx=await browser.newContext({...devices['iPhone 13'],reducedMotion:'reduce'});
  await ctx.route('https://**/*',route=>route.abort());
  await ctx.addInitScript(()=>sessionStorage.lineupSplashSeen='1');
  const p=await ctx.newPage();p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(7000);
  const $=s=>p.locator(s);
  await p.goto(url);await $('#seasonSelect').waitFor({state:'attached'});
  const state=()=>p.evaluate(()=>JSON.parse(localStorage.skyDraftV3));
  await $('#newGameBtn').tap();await $('#gameStart').fill('09:35');await $('#gameOpponent').fill('タッチ検証');
  await $('#themeMode').selectOption('dark');await $('#battingMode').selectOption('nine');await $('#settingsDoneBtn').tap();
  await $('.player-name').nth(0).tap();await $('.player-name').nth(1).tap();
  await p.waitForFunction(()=>JSON.parse(localStorage.skyDraftV3).battingOrder[0]==='p2');
  await $('#inningButtons button').nth(3).tap();await $('#fieldView').tap();
  await $('[data-pos="1"]').tap();await $('[data-pos="2"]').tap();
  await p.waitForFunction(()=>JSON.parse(localStorage.skyDraftV3).defenseChanges.p5?.[3]==='2');
  await $('#lineView').tap();await $('.bench-wrap summary').tap();await $('.player-name').first().tap();await $('#benchList button').first().tap();
  await p.waitForFunction(()=>JSON.parse(localStorage.skyDraftV3).lineupByInning[3][0]==='p10');
  await $('#inningButtons button').nth(2).tap();assert.match(await $('.player-name').first().innerText(),/選手B/);
  await $('#inningButtons button').nth(3).tap();assert.match(await $('.player-name').first().innerText(),/選手J/);
  await $('#saveBtn').tap();await p.waitForFunction(()=>JSON.parse(localStorage.skyDraftV3).currentSavedOrderId);
  await p.reload();assert.equal((await state()).game.start,'09:35');
  assert.equal(await $('html').getAttribute('data-theme'),'dark');
  await $('[data-tab="history"]').tap();await $('.history-summary').tap();await $('[data-action="share"]').tap();
  await $('#issueLink').tap();const link=await $('#shareResult input').inputValue();
  const viewer=await ctx.newPage();await viewer.goto(link);await viewer.locator('.paper').waitFor();
  await viewer.locator('[data-inning="2"]').tap();
  assert.match(await viewer.locator('.paper').innerText(),/選手J/);
  for(const q of [viewer,p])assert.ok(await q.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert.deepEqual(errors,[]);
  console.log('PASS WebKit iPhone 13 emulation: touch editing, 3/2/3 substitution, field swaps, save, reload, dark theme and encrypted viewer');
}catch(error){
  console.error(errors);
  const p=browser.contexts()[0].pages()[0];
  if(process.env.LINEUP_SCREENSHOTS)await p.screenshot({path:process.env.LINEUP_SCREENSHOTS+'/webkit-issue.png'});
  throw error;
}finally{await browser.close();server.close();}
