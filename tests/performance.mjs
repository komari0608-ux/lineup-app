import {createRequire} from 'node:module';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {preview} from './preview.mjs';

const require=createRequire(import.meta.url);
const {chromium}=require(process.env.LINEUP_PLAYWRIGHT||'playwright');
const browser=await chromium.launch({headless:true,...(process.env.LINEUP_BROWSER?{executablePath:process.env.LINEUP_BROWSER}:{})});
const out=process.env.LINEUP_SCREENSHOTS;
const results=[];
async function benchmark(baseline,count){
  const {server,url}=await preview(0,baseline);
  const ctx=await browser.newContext({viewport:{width:390,height:844},reducedMotion:'reduce'});
  await ctx.route('https://**/*',r=>r.abort());
  await ctx.addInitScript(()=>{
    sessionStorage.lineupSplashSeen='1';
    window.reads={};
    for(const [proto,name] of [[IDBObjectStore.prototype,'get'],[IDBObjectStore.prototype,'getAll'],[IDBIndex.prototype,'getAll']]){
      const original=proto[name];proto[name]=function(...args){
        const r=original.apply(this,args),k=this.objectStore?.name||this.name;
        r.addEventListener('success',()=>{window.reads[k]=(window.reads[k]||0)+(Array.isArray(r.result)?r.result.length:Number(!!r.result));});return r;
      };
    }
  });
  try{
    const p=await ctx.newPage();p.setDefaultTimeout(12000);await p.goto(url);
    if(!baseline)await p.locator('#seasonSelect option').first().waitFor({state:'attached'});
    await p.evaluate(async({baseline,count})=>{
      const sample=JSON.parse(localStorage[baseline?'lineupPlannerV10OrderInlineGame':'skyDraftV2']);
      const days=(y,d)=>new Date(Date.UTC(y,0,d)).toISOString().slice(0,10);
      const rows=[];
      for(let y=2026;y<=(count>50?2030:2026);y++){
        const scope=y===2026?'season-2026-C':'year'+y;
        if(!baseline&&y!==2026)rows.push({id:scope,scope:'directory',value:{year:String(y),division:'A',team:{...sample.team,year:String(y),division:'A'},players:sample.players,retired:[]}});
        for(let g=1;g<=(count>50?130:count);g++){
          const game={...sample.game,date:days(y,g),opponent:'テスト校'+String(g).padStart(3,'0'),tournament:'模擬大会'+g};
          const updated=game.date+'T10:00:00Z',id='match-'+y+'-'+g;
          const plans=Array.from({length:count>50?3:1},(_,k)=>{
            const pid=id+'-'+k,st={...sample,game,matchId:id,seasonId:scope,currentSavedOrderId:pid,planName:'案'+(k+1),planStamp:pid};
            delete st.newOrderBaseline;
            return {id:pid,name:st.planName,updated,stamp:pid,updatedAt:updated,savedAt:updated,state:st};
          });
          if(baseline)rows.push(...plans);else rows.push({scope,id,value:{updated,game,plans,final:g%2?'':plans[0].id}});
        }
      }
      if(baseline)localStorage.lineupPlannerSavedOrders=JSON.stringify(rows);
      else {
        const db=await new SkyLibrary.Library(()=>{},()=>{}).db;
        const tx=db.transaction(['cards','items'],'readwrite');
        for(const row of rows){
          const {id,scope,value}=row;
          tx.objectStore('items').put({...row,revision:1,stamp:id,dirty:0});
          tx.objectStore('cards').put(scope==='directory'?{id,scope,year:value.year,division:value.division}:{id,scope,...value,plans:value.plans.map(({state,...p})=>p)});
        }
        await new Promise((ok,fail)=>{tx.oncomplete=ok;tx.onabort=fail;});
        db.close();
      }
    },{baseline,count});
    await p.reload();
    const data=await p.evaluate(async({baseline,count})=>{
      const $=s=>document.querySelector(s),perf=performance;
      const wait=async fn=>{const begin=perf.now();while(!fn()){if(perf.now()-begin>8000)throw new Error('timed out '+fn.toString());await new Promise(r=>requestAnimationFrame(r));}};
      const measure=async(fn,predicate)=>{const t=perf.now();fn();await wait(predicate);await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));return Math.round(perf.now()-t);};
      const input=(selector,v)=>{const el=$(selector);el.value=v;el.dispatchEvent(new Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}));};
      if(!baseline)await wait(()=>$('#seasonSelect option'));
      const load=Math.round(perf.getEntriesByType('navigation')[0].loadEventEnd);
      const result={baseline,count,load,initialReads:{...window.reads}};
      result.list=await measure(()=>$('button[data-tab=history]').click(),()=>!!$('.history-summary'));
      result.visibleCards=document.querySelectorAll('.history-summary').length;
      result.listReads={...window.reads};
      if(count>50){
        result.switch=await measure(()=>input('#seasonSelect','year2030'),()=>$('#seasonBtn').textContent.includes('2030')&&$('.history-summary')?.textContent.includes('2030'));
        if(!$('#historyCount').textContent.includes('130'))throw new Error('Missing matches');
      }
      result.search=await measure(()=>input('#historySearch','テスト校007'),()=>document.querySelectorAll('.history-summary').length===1&&$('.history-summary').textContent.includes('007'));
      if(count>50){
        input('#historySearch','模擬大会7');if(!$('.history-summary'))throw new Error('Tournament missing');
        input('#historySearch','2030-01-07');input('#monthFilter','01');input('#stageFilter','draft');
        if(document.querySelectorAll('.history-summary').length!==1)throw new Error('Date/month/state filter failed');
      }
      $('.history-summary').click();
      result.open=await measure(()=>$('[data-history-action=load]').click(),()=>$('#orderPanel').classList.contains('active')&&$('#gameSummary').textContent.includes('007'));
      const k=baseline?'lineupPlannerV10OrderInlineGame':'skyDraftV2';
      result.save=await measure(()=>{
        $('#settingsBtn').click();input('#gameLimit','90');$('#settingsDoneBtn').click();$('#saveBtn').click();if(!$('#saveChoiceModal').hidden)$('#saveOverwriteBtn').click();
      },()=>baseline?JSON.parse(localStorage.lineupPlannerSavedOrders).some(e=>e.state.game.limit==='90'):JSON.parse(localStorage[k]).planStamp.includes('-')&&!JSON.parse(localStorage[k]).planStamp.startsWith('match-'));
      result.totalLocalReads={...window.reads};
      return result;
    },{baseline,count});
    console.log(JSON.stringify(data));results.push(data);
  }finally{await ctx.close();server.close();}
}
try{
  for(const [base,count] of [[true,50],[false,50],[false,1950]])await benchmark(base,count);
  if(out){await mkdir(out,{recursive:true});await writeFile(path.join(out,'performance.json'),JSON.stringify(results,null,2));}
}finally{await browser.close();}
