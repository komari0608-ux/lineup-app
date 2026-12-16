// Layout regressions must be checked inside the sheet, not just at page level.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import {preview} from './preview.mjs';

const {chromium,webkit,devices}=createRequire(import.meta.url)(process.env.LINEUP_PLAYWRIGHT||'playwright');
const {server,url}=await preview();
const out=process.env.LINEUP_SCREENSHOTS;
if(out)await mkdir(out,{recursive:true});

async function measure(p){
  return p.evaluate(()=>{
    const rect=el=>el.getBoundingClientRect();
    const $=s=>document.querySelector(s),issues=[];
    const sheet=$('.settings-sheet');
    const check=(ok,id)=>{if(!ok)issues.push(id);};
    check(rect(sheet).left>=0&&rect(sheet).right<=innerWidth,'sheet outside viewport');
    for(const box of document.querySelectorAll('.settings-sheet,.gamebox,.game-line,.game-field,.toolbar,.setting-field,.calendar-panel')){
      if(box.getClientRects().length)check(box.scrollWidth<=box.clientWidth+1,box.className+' scrolls horizontally');
    }
    for(const control of document.querySelectorAll('.game-field :is(input,button,select),.settings-sheet select')){
      if(!control.getClientRects().length)continue;
      const el=rect(control),parent=rect(control.parentElement);
      check(el.left>=parent.left-1&&el.right<=parent.right+1,control.id+' out of column');
      check(el.height>=44,control.id+' tap target');
    }
    for(const label of document.querySelectorAll('.game-field-label,.setting-field span')){
      check(rect(label).height<=parseFloat(getComputedStyle(label).fontSize)*1.6,label.textContent+' wraps');
    }
    const date=rect($('#gameDateBtn')),time=rect($('#gameStart')),limit=rect($('#gameLimit'));
    check(Math.abs(date.width-time.width)<1&&time.left-date.right>=7,'date/time columns');
    check(time.width>=120&&limit.width>=80,'time fields too narrow');
    check(rect($('.gamebox')).right-time.right>=9,'time field encroaches on padding');
    check(Math.abs(time.right-rect($('#gameOpponent')).right)<1,'time and opponent edge');
    check(Math.abs(date.top-time.top)<1,'date/time baseline');
    const canvas=document.createElement('canvas').getContext('2d');
    for(const el of [$('#displayMode'),$('#gameFormat'),$('#gameInnings')]){
      const cs=getComputedStyle(el);
      canvas.font=cs.fontWeight+' '+cs.fontSize+' '+cs.fontFamily;
      check(el.clientWidth>=canvas.measureText(el.selectedOptions[0].textContent).width+21,el.id+' text');
    }
    return {issues,timeType:$('#gameStart').type};
  });
}

async function test(engine,width,height,locale,mobile){
  const ctx=await engine.newContext({...(mobile?devices['iPhone 13']:{}),viewport:{width,height},deviceScaleFactor:1,locale,reducedMotion:'reduce'});
  try{
    await ctx.route('https://**/*',r=>r.abort());
    await ctx.addInitScript(()=>sessionStorage.lineupSplashSeen='1');
    const p=await ctx.newPage(),errors=[];
    p.setDefaultTimeout(8000);p.on('pageerror',e=>errors.push(e.message));
    const $=s=>p.locator(s),name=[engine.browserType().name(),width,locale].join('-');
    await p.goto(url);await $('#seasonSelect option').first().waitFor({state:'attached'});
    await $('#newGameBtn').click();
    assert.equal(await $('#gameStart').inputValue(),'');
    assert.equal(await $('#gameLimit').inputValue(),'');
    const initial=await measure(p);
    if(engine.browserType()===chromium)assert.equal(initial.timeType,'time');
    assert.deepEqual(initial.issues,[],name+' empty');
    await $('#gameStart').fill('23:59');await $('#gameLimit').fill('120');
    await $('#gameFormat').selectOption('イニング制');
    await $('#displayMode').selectOption('nickNumber');
    await $('#battingMode').selectOption('custom');
    for(const theme of ['light','dark']){
      await $('#themeMode').selectOption(theme);
      await p.evaluate(()=>{document.activeElement.blur();document.querySelector('.settings-sheet').scrollTop=0;});
      assert.deepEqual((await measure(p)).issues,[],name+' '+theme);
      if(out)await p.screenshot({path:path.join(out,name+'-'+theme+'.png'),animations:'disabled',scale:'css'});
    }
    await $('#gameDateBtn').click();await $('#dateCalendar').waitFor();
    assert.deepEqual((await measure(p)).issues,[],name+' calendar');
    await $('#gameDateBtn').click();await $('#settingsDoneBtn').click();
    await p.reload();await $('#settingsBtn').click();
    assert.equal(await $('#gameStart').inputValue(),'23:59');
    assert.equal(await $('#gameLimit').inputValue(),'120');
    await $('#settingsDoneBtn').click();
    await $('button[data-tab="players"]').click();
    const swatch=$('.color-input').first();
    if(await swatch.evaluate(n=>n.type==='text')){
      assert.equal(await swatch.evaluate(n=>getComputedStyle(n).getPropertyValue('--swatch').trim()),await swatch.inputValue());
      await swatch.focus();
      assert.ok(await swatch.evaluate(n=>n.scrollWidth<=n.clientWidth+1));
      await swatch.blur();
    }
    await $('button[data-tab="history"]').click();
    await $('#seasonForm summary').click();
    for(const selector of ['.form-grid','.filters','#playerPanel']){
      assert.ok(await $(selector).evaluate(n=>n.scrollWidth<=n.clientWidth+1),name+' '+selector);
    }
    assert.deepEqual(errors,[]);
    console.log('PASS',name,'input',initial.timeType);
  }finally{await ctx.close();}
}

try{
  for(const kind of [webkit,chromium]){
    const engine=await kind.launch({headless:true,...(kind===chromium&&process.env.LINEUP_BROWSER?{executablePath:process.env.LINEUP_BROWSER}:{})});
    try{
      for(const [w,h] of [[320,648],[360,780],[375,812],[390,844],[393,852],[430,932],[844,390]])
        await test(engine,w,h,'ja-JP',true);
      await test(engine,320,648,'en-US',true);
      if(kind===chromium)await test(engine,1440,940,'ja-JP',false);
    }finally{await engine.close();}
  }
}finally{server.close();}
