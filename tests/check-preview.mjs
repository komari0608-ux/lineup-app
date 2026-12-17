// Smoke test for the two local demo servers. Never accepts a hostname argument.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import path from 'node:path';
const {chromium}=createRequire(import.meta.url)(process.env.LINEUP_PLAYWRIGHT||'playwright');
const browser=await chromium.launch({headless:true,...(process.env.LINEUP_BROWSER?{executablePath:process.env.LINEUP_BROWSER}:{})});
const pages=[];
try{
  for(const port of [4183,4184,4185]){
    const ctx=await browser.newContext({viewport:port===4184?{width:1440,height:940}:{width:390,height:844},reducedMotion:'reduce'});
    await ctx.addInitScript(()=>sessionStorage.lineupSplashSeen='1');
    await ctx.route('https://**/*',r=>r.abort());
    const p=await ctx.newPage();
    p.on('pageerror',err=>console.log(err.message));
    p.on('console',m=>{if(m.type()==='error'&&!m.text().includes('font'))console.log(m.text().slice(0,160));});
    pages.push(p);
    await p.goto('http://127.0.0.1:'+port+'/'+(port===4183?'?sample=10':''));
    await p.waitForFunction(()=>!!document.querySelector('#seasonSelect option'));
    if(port===4183){
      await p.waitForURL('**/?records=1',{timeout:60000});
      await p.locator('.history-summary').first().waitFor();
      assert.equal(await p.locator('#seasonSelect option').count(),10);
      assert.equal(await p.locator('#historyCount').textContent(),'130試合');
      if(process.env.LINEUP_SCREENSHOTS)await p.screenshot({path:path.join(process.env.LINEUP_SCREENSHOTS,'sample.png')});
      console.log('PASS loopback 4183 demo 10 seasons, 130 games in first season');
    }else{
      await p.waitForFunction(()=>document.querySelector('#saveNote')?.textContent==='共有済み',null,{timeout:15000});
    }
  }
  const [,left,right]=pages;
  for(const [from,to,n] of [[left,right,3],[right,left,5],[left,right,0]]){
    await from.locator('#inningButtons button').nth(n).click();
    await to.waitForFunction(n=>JSON.parse(localStorage.skyDraftV3).selectedInning===n,n,{timeout:8000});
  }
  console.log('PASS loopback 4184 and 4185 signed into emulator, synchronized both ways, returned to initial');
}catch(error){
  for(const p of pages)console.log(p.url(),await p.locator('#saveNote,#cloudStatus,#storageWarning,dialog[open]').allTextContents());
  throw error;
}finally{await browser.close();}
