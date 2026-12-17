// Strictly local. Loaded by the loopback preview and browser benchmarks only.
(() => {
  if(!['127.0.0.1','localhost'].includes(location.hostname))return;
  const fixture=async (report=()=>{})=>{
    const st=SkyLibrary.cleanState(JSON.parse(localStorage.skyDraftV3));
    if(st.players.length!==10||st.players[0].nickname!=='選手A'||localStorage.lineupCloudEnabled==='1')throw new Error('サンプルは空の検証環境でのみ作成できます。');
    const lib=new SkyLibrary.Library(()=>{},()=>{});
    if((await lib.list('directory')).some(s=>s.id!=='season-2026-C'&&!s.id.startsWith('demo-year-')))throw new Error('別の年度が保存されています。');
    if((await lib.list('season-2026-C')).some(s=>!s.id.startsWith('demo-match-')))throw new Error('作成済みの試合を保持します。別のブラウザープロファイルでお試しください。');
    const times=[],counts=[],letters=['C','B','A'];
    let count=0,plans=0;
    const marks=[50,51,129,130,131,390,1300];
    const players=st.players.map((p,i)=>({...p,nickname:'架空選手'+String.fromCharCode(65+i),number:String(i+1)}));
    for(let y=0;y<10;y++){
      const scope=y?'demo-year-'+y:'season-2026-C',year=String(2026+y),division=letters[y%3];
      const team={year,division,name:'架空野球クラブ'};
      if(y&&!await lib.raw(scope))await lib.edit(scope,'directory',()=>({year,division,team,players,retired:[],startDate:year+'-04-01'}));
      const cached=new Set((await lib.list(scope)).map(c=>c.id));
      for(let i=0;i<130;i++){
        const id='demo-match-'+y+'-'+i;
        const updated=new Date(Date.UTC(+year,3,1+Math.floor(i/2)*4,i%2?4:1)).toISOString();
        const game={date:updated.slice(0,10),start:i%2?'13:00':'10:00',place:'市民球場',tournament:'架空の交流大会',format:'時間制',limit:'85',innings:6,
          opponent:'架空チーム'+String(Math.floor(i/2)+1).padStart(2,'0'),gameNumber:String(1+i%2)};
        const variants=['基本案','守備重視','攻撃重視'].map((name,k)=>{
          const pid='plan-'+k;
          const state={...st,players,team,seasonId:scope,matchId:id,game,planName:name,currentSavedOrderId:pid,planStamp:pid};
          const line=players.map(p=>p.id);
          state.battingOrder=line.slice(k).concat(line.slice(0,k));
          state.lineupByInning={};
          state.defenseChanges=k?{p1:{3:'6'},p2:{3:'5'}}:{};
          return {id:pid,name,stamp:pid,state,updated};
        });
        if(!cached.has(id)){
          const t=performance.now();
          await lib.edit(id,scope,()=>({game,plans:variants,created:updated,updated,final:'plan-0'}));
          times.push(performance.now()-t);
        }
        count++;plans+=3;
        if(marks.includes(count)){
          const db=await lib.db;
          const actual=await new Promise(ok=>{const r=db.transaction('cards').objectStore('cards').count();r.onsuccess=()=>ok(r.result);});
          counts.push([count,actual-y-1]);
          report(count);
        }
      }
    }
    return {count,plans,times,counts};
  };
  window.seedFixtures=fixture;
  if(new URLSearchParams(location.search).get('sample')==='10'){
    const timer=setInterval(async()=>{
      if(!document.querySelector('#seasonSelect option'))return;
      clearInterval(timer);
      const status=document.createElement('dialog');
      status.style.cssText='border:0;border-radius:16px;padding:24px;max-width:80vw';
      document.body.append(status);status.showModal();
      status.textContent='架空の試合を準備中…';
      try{
        await fixture(n=>{status.textContent='架空の試合を準備中　'+n+' / 1,300';});
        location.replace('/?records=1');
      }catch(e){
        status.textContent=e.message;
        const button=document.createElement('button');button.textContent='戻る';
        button.onclick=()=>location.replace('/');status.append(button);
      }
    },100);
  }
  if(new URLSearchParams(location.search).has('records')){
    const timer=setInterval(()=>{
      if(!document.querySelector('#seasonSelect option'))return;
      clearInterval(timer);document.querySelector('[data-tab="history"]').click();
    },100);
  }
})();
