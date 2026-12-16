window.SkyStudio = function(api){

'use strict';
const {$,get,escapeHtml:h,showToast:toast}=api;
const {Library,uid,canonicalName,seasonId,cleanState}=window.SkyLibrary;
const now=()=>new Date().toISOString();
const today=()=>{const d=new Date();return new Date(d-d.getTimezoneOffset()*60000).toISOString().slice(0,10);};
const dateText=s=>String(s||'').replaceAll('-','/');
const sid=()=>seasonId(get());
const teamLabel=s=>s.unclassified?'未分類':`${s.label||s.year} ｜ ${s.division}チーム${s.teamName?' ・ '+s.teamName:''}`;
const nameOf=p=>p.name||'想定1';
const activePlans=v=>v.plans.filter(p=>!p.deleted);
const commonKeys=['date','place','start','opponent','gameNumber','tournament','format','limit'];
const gameKey=g=>JSON.stringify(commonKeys.map(k=>g[k]??''));
const safe=handler=>async(...args)=>{try{await handler(...args);}catch(e){failed(e);}};
const on=(id,event,fn)=>$(id).addEventListener(event,safe(fn));
const click=(id,fn)=>on(id,'click',fn);
const toggle=(id,active)=>$(id).setAttribute('aria-pressed',String(active));
const warning=(message='')=>{$('storageWarning').textContent=message;$('storageWarning').hidden=!message;};
function failed(e){warning(e?.name==='QuotaExceededError'?'容量不足で保存できません。バックアップを保存してください。':e?.message||'保存できませんでした。入力内容を確認してください。');}
let status='',archiveStatus='',clock='',cloud=null,connected=false,ready,busy=false;
let field=false,previous=null,replaying=false,past=[],future=[],drag=null;
let currentRoster,rosterTimer,seasonList=[],cards=[],scopeLoaded='',sort='updated',page=0,trash=false,expanded='',token=0;
let openPending=null,selectedPlans=new Set(),lastFilter='',currentCompare=null;
const labelTime=()=>{$('savedTime').textContent=archiveStatus || (status==='offline'?'オフライン':status==='synced'?'同期済み':status==='error'||status==='conflict'||status==='account'?'同期を確認':status==='pending'||status==='saving'?'同期中':'端末保存')+' '+clock;};
const library=new Library((id,scope)=>{
  if(scope==='directory')refreshSeasons().catch(failed);
  if(api.tab()==='history')drawConflicts().catch(failed);
  if(scope===sid()){scopeLoaded='';if(api.tab()==='history')history(sort);if(!$('planActions').hidden)plansMenu().catch(failed);}
},value=>{archiveStatus=value;labelTime();if(value.includes('競合'))warning(value);});
const coach=window.SkyCoach(api,library,()=>connected?cloud:null);
function cloudStatus(info){
  status=info.status;
  if(['local','account','conflict'].includes(status)){connected=false;library.stop();}
  if(status==='synced'&&cloud&&info.uid===cloud.owner){
    const reconnect=!connected||library.scope!==sid();
    connected=true;
    if(reconnect)library.connect(cloud,sid()).then(recoverRoster).catch(failed);
  }
  labelTime();
}
function setCloud(next){library.stop();connected=false;cloud=next;}
function renderUndo(){$('undoBtn').disabled=!past.length;$('redoBtn').disabled=!future.length;}
function reset(){
  previous=structuredClone(get());past=[];future=[];field=false;expanded='';selectedPlans.clear();
  $('planActions').hidden=true;$('comparison').hidden=true;currentCompare=null;
  $('copyRange').open=false;api.resetSelection();renderUndo();
}
function saved(hydrating){
  const st=get();
  if(!hydrating&&!replaying&&previous&&st.matchId===previous.matchId && sid()===seasonId(previous)
    && api.orderContentKey(previous)!==api.orderContentKey(st)){
    const key=document.activeElement?.id;
    if(!key || key!==past.at(-1)?.key || !document.activeElement?.matches('input') || Date.now()-past.at(-1).time>1200){
      past.push({snapshot:previous,key,time:Date.now()});if(past.length>60)past.shift();
    }
    future=[];
  }
  previous=structuredClone(st);renderUndo();
  clock=new Date().toLocaleTimeString('ja-JP',{hour:'2-digit',minute:'2-digit'});labelTime();
  if($('storageWarning').textContent.startsWith('容量不足'))warning();
}
function travel(from,to){
  if(!from.length||api.busy())return;
  const dest=from.pop().snapshot,st=get();
  to.push({snapshot:structuredClone(st)});
  for(const k of ['currentSavedOrderId','currentSavedOrderKey','planStamp','newOrderBaseline'])dest[k]=st[k];
  dest.selectedInning=Math.min(st.selectedInning,dest.game.innings);
  replaying=true;
  try{api.replaceDraft(dest);rosterChanged();}finally{replaying=false;}
}
function teamRecord(st){
  return {year:String(st.team.year||'2026'),division:st.team.division||'C',players:structuredClone(st.players),retired:[],team:structuredClone(st.team)};
}
async function refreshSeasons(){
  const current=sid(),dir=await library.list('directory');
  if(current!==sid())return;
  seasonList=dir.sort((a,b)=>b.year.localeCompare(a.year)||a.division.localeCompare(b.division,'ja'));
  let item;
  try{item=await library.get(current);}
  catch(e){
    // An interrupted download may leave a newer header without its roster.
    // Let the active draft start and reconnect before fetching the body again.
    if(e.code!=='missing-body')throw e;
  }
  if(current!==sid())return;
  currentRoster=item?.value||teamRecord(get());
  $('seasonBtn').textContent=teamLabel(currentRoster);
  if(!document.querySelector('#seasonTools details[open]'))drawSeasons();
  renderRetired();
}
function drawSeasons(){
  const team=currentRoster||teamRecord(get()),year=+team.year+1;
  const opts=seasonList.filter(s=>!s.deleted).map(s=>`<option value="${h(s.id)}" ${s.id===sid()?'selected':''}>${h(teamLabel(s))}</option>`).join('');
  $('seasonTools').innerHTML=`<div class="row-actions"><select id="seasonSelect" aria-label="年度・チーム">${opts}</select><button id="editSeason">年度設定</button></div>
    <details id="seasonForm"><summary>年度・チームを追加</summary>
      <div class="form-grid"><label>年度<input id="seasonYear" type="number" min="1900" max="9999" value="${year}"></label>
      <label>チーム区分<input id="seasonGroup" maxlength="24" value="${h(({C:'B',B:'A'})[team.division]||team.division)}"></label>
      <label>年度名（任意）<input id="seasonLabel" maxlength="32" placeholder="例　春季"></label>
      <label>チーム名（任意）<input id="seasonName" maxlength="60" placeholder="チーム名"></label>
      <label>年度開始日<input type="date" id="seasonStart" value="${year}-04-01"></label></div>
      <small>試合は選択中の年度に保存します。日付で自動移動しません。</small>
      <label class="copyChoice"><input type="checkbox" id="carryRoster" checked> 選択中の年度から選手・在籍状況をコピー</label>
      <div class="row-actions"><button class="accent" id="addSeason">年度を作成</button>
      <button type="button" class="danger" id="removeSeason" hidden>年度を削除</button></div></details>
      ${seasonList.some(s=>s.deleted)?`<details><summary>削除した年度</summary><div class="row-actions">${seasonList.filter(s=>s.deleted).map(s=>`<button data-season-restore="${h(s.id)}">${h(teamLabel(s))} を復元</button>`).join('')}</div></details>`:''}`;
  on('seasonYear','change',()=>{$('seasonStart').value=$('seasonYear').value+'-04-01';});
  click('removeSeason',async()=>{
    const id=sid(),other=seasonList.find(s=>!s.deleted&&s.id!==id);
    if(!other)return toast('年度を1つ以上残してください');
    if(!confirm(teamLabel(team)+' と所属する試合を非表示にします。削除した年度から復元できます。'))return;
    $('seasonForm').open=false;
    await switchSeason(other.id);
    await library.edit(id,'directory',v=>({...v,deleted:now()}));
    await refreshSeasons();drawSeasons();
  });
  on('seasonSelect','change',e=>switchSeason(e.target.value));
  click('editSeason',()=>{
    const form=$('seasonForm');form.open=true;form.dataset.edit='yes';form.querySelector('summary').textContent='年度・チームの変更';
    $('seasonYear').value=team.year;$('seasonGroup').value=team.division;$('addSeason').textContent='変更を保存';
    form.querySelector('.copyChoice').hidden=true;
    $('seasonLabel').value=team.label||'';$('seasonName').value=team.teamName||team.team?.name||'';
    $('seasonStart').value=team.startDate||'';$('removeSeason').hidden=false;
  });
  $('seasonForm').addEventListener('toggle',()=>{if(!$('seasonForm').open&&$('seasonForm').dataset.edit)drawSeasons();});
  click('addSeason',async()=>{
    const year=$('seasonYear').value,division=$('seasonGroup').value.trim(),edit=$('seasonForm').dataset.edit;
    if(!/^\d{4}$/.test(year)||+year<1900||!division) return toast('年度とチーム区分を入力してください');
    const info={label:$('seasonLabel').value.trim(),teamName:$('seasonName').value.trim(),startDate:$('seasonStart').value};
    if(seasonList.some(s=>!s.deleted&&canonicalName(s.teamName)===canonicalName(info.teamName)&&s.year===year&&canonicalName(s.division)===canonicalName(division)&&(!edit||s.id!==sid())))return toast('登録済みの年度・チームです');
    await flushRoster();
    if(edit){
      await library.edit(sid(),'directory',v=>({...v,...info,unclassified:false,year,division,team:{...v.team,year,division,name:info.teamName||v.team?.name||''}}));
      Object.assign(get().team,{year,division,name:info.teamName||get().team.name});api.saveState();$('seasonForm').open=false;await refreshSeasons();drawSeasons();return;
    }
    const copy=$('carryRoster').checked,source=(await library.get(sid()))?.value||team;
    const value={...info,year,division,team:{...get().team,year,division,name:info.teamName||get().team.name},players:copy?structuredClone(source.players):[],retired:copy?structuredClone(source.retired||[]):[]};
    const id=uid();await library.edit(id,'directory',()=>value);
    $('seasonForm').open=false;await switchSeason(id);
  });
}
async function switchSeason(id){
  if(!id||id===sid())return;
  await flushRoster();
  const target=(await library.get(id))?.value;
  if(!target||target.deleted)throw new Error('年度を読み込めませんでした');
  const old=structuredClone(get());
  if(!(await library.raw(sid()))?.value.deleted)await library.edit(sid(),'directory',v=>({...v||teamRecord(old),draft:old}));
  const next=target.draft?structuredClone(target.draft):api.createNewOrderState(old);
  if(!target.draft){
    next.players=structuredClone(target.players);next.battingOrder=next.players.map(p=>p.id);
    next.startPositions=Object.fromEntries(next.players.map((p,i)=>[p.id,i<9?String(i+1):'B']));
    next.lineupByInning={};next.planName='想定1';api.ensureStructures(next);
  }
  next.team={...target.team,year:target.year,division:target.division};next.seasonId=id;
  if(!target.draft)next.newOrderBaseline=api.orderContentKey(next);
  currentRoster=target;scopeLoaded='';page=0;trash=false;
  for(const key of ['historySearch','monthFilter','periodFilter','stageFilter'])$(key).value='';
  reset();api.replaceDraft(next,'history');reset();await refreshSeasons();history(sort);
  if(connected)await library.connect(cloud,id);
  toast(teamLabel(target));
}
function rosterChanged(){
  try{localStorage.setItem('skyRosterPendingV3',sid());}catch(error){failed(error);}
  clearTimeout(rosterTimer);
  rosterTimer=setTimeout(()=>flushRoster().catch(failed),350);
}
async function flushRoster(recover=false){
  if(!rosterTimer&&!recover)return;
  clearTimeout(rosterTimer);rosterTimer=null;
  const st=structuredClone(get()),id=sid();
  const players=st.players;
  const record=await library.edit(id,'directory',v=>{
    const value=v||teamRecord(st);
    // Editing an old plan must not silently remove newer registrations.
    const retired=new Set((value.retired||[]).map(p=>p.id));
    const incoming=new Map(players.filter(p=>!retired.has(p.id)).map(p=>[p.id,p]));
    const all=new Map(value.players.map(p=>[p.id,p]));
    for(const [pid,p] of incoming)all.set(pid,p);
    value.players=[...all.values()];
    return value;
  });
  if(!rosterTimer&&sid()===id){
    currentRoster=record.value;
    localStorage.removeItem('skyRosterPendingV3');
  }
}
function duplicatePlayer(nick,full){
  const name=canonicalName(full||nick);
  return [...get().players,...(currentRoster?.retired||[])].some(p=>name===canonicalName(full?p.fullName:p.nickname)||(!full&&name===canonicalName(p.fullName)));
}
function renderRetired(){
  const list=currentRoster?.retired||[];
  $('retiredPlayers').innerHTML=list.length?`<details><summary>退団・非在籍 ${list.length}人</summary>${list.map(p=>`<div class="row-actions"><span>${h(p.nickname)}　${h(p.number||'')}</span><button data-return="${h(p.id)}">再登録</button></div>`).join('')}</details>`:'';
}
async function retire(id,button){
  if(button.dataset.confirm!=='1'){button.dataset.confirm='1';button.textContent='確定';setTimeout(()=>{button.textContent='退団';button.dataset.confirm='';},3500);return;}
  await flushRoster();
  const st=get(),profile=st.players.find(p=>p.id===id);
  if(!profile)return;
  await library.edit(sid(),'directory',v=>({...v,players:v.players.filter(p=>p.id!==id),retired:[...(v.retired||[]).filter(p=>p.id!==id),profile]}));
  st.players=st.players.filter(p=>p.id!==id);st.battingOrder=st.battingOrder.filter(k=>k!==id);
  delete st.startPositions[id];delete st.defenseChanges[id];
  for(const line of Object.values(st.lineupByInning)){const i=line.indexOf(id);if(i>=0)line.splice(i,1);}
  api.ensureStructures();api.resetSelection();api.saveState();api.render();await refreshSeasons();toast('非在籍に変更しました');
}
function fresh(next){
  next.matchId=uid();next.seasonId=sid();next.planName='想定1';delete next.planStamp;delete next.sourceGame;
  if(currentRoster){
    const roster=rosterTimer||localStorage.getItem('skyRosterPendingV3')===sid()?get().players:currentRoster.players;
    next.players=structuredClone(roster);
    next.battingOrder=next.battingOrder.filter(id=>roster.some(p=>p.id===id));
    next.startPositions=Object.fromEntries(roster.map(p=>[p.id,next.startPositions[p.id]||'B']));
    for(const p of roster)if(!next.battingOrder.includes(p.id))next.battingOrder.push(p.id);
    Object.assign(next.team,{...currentRoster.team,year:currentRoster.year,division:currentRoster.division});
  }
}
async function persist(asNew=false,leaving=false){
  if(busy)throw new Error('保存中です');
  busy=true;
  try{
    await ready;await flushRoster();
    const st=get(),before=api.orderContentKey(st),scope=sid(),stamp=uid(),updated=now();
    const id=st.matchId||uid(),target=asNew?'':st.currentSavedOrderId;
    const snapshot=cleanState(st);
    let saved,conflict=false,held=false;
    await library.edit(id,scope,value=>{
      const v=value||{game:snapshot.game,plans:[],final:''};
      let prior=v.plans.find(p=>p.id===target);
      // Another device can edit match details through a different plan.
      // Preserve the local proposal separately instead of changing those shared fields.
      if(value&&((st.sourceGame&&st.sourceGame!==gameKey(v.game)&&gameKey(snapshot.game)!==gameKey(v.game))||
          (target&&(!prior||prior.deleted)))){
        held=true;return null;
      }
      if(prior && prior.stamp!==st.planStamp){
        conflict=true;prior=null;
      }
      const planId=prior?.id||uid();
      const name=(asNew?`想定${v.plans.length+1}`:st.planName?.trim()||'想定1')+(conflict?'・競合コピー':'');
      snapshot.sourceGame=gameKey(snapshot.game);
      Object.assign(snapshot,{matchId:id,seasonId:scope,planName:name,planStamp:stamp,currentSavedOrderId:planId,currentSavedOrderKey:api.saveKey(snapshot)});
      saved={id:planId,name,stamp,updated,state:snapshot};
      if(prior)v.plans[v.plans.indexOf(prior)]=saved;else v.plans.push(saved);
      // The adoption pointer follows the stable plan ID.
      v.updated=updated;v.game=snapshot.game;return v;
    });
    if(held){
      const pid=uid();
      Object.assign(snapshot,{currentSavedOrderId:pid,planStamp:stamp,sourceGame:gameKey(snapshot.game)});
      await library.hold(scope,{game:snapshot.game,created:updated,updated,final:'',plans:[
        {id:pid,state:snapshot,stamp,name:snapshot.planName||'想定1',updated}
      ]});
      throw new Error('共有先で試合情報が変更または削除されました。試合・記録に競合コピーを保管しました。');
    }
    if(get()!==st||before!==api.orderContentKey(st))throw new Error('保存中に入力がありました。最新の内容でもう一度保存してください。');
    Object.assign(st,{matchId:id,seasonId:scope,sourceGame:snapshot.sourceGame,planName:saved.name,currentSavedOrderId:saved.id,currentSavedOrderKey:snapshot.currentSavedOrderKey,planStamp:stamp});
    st.newOrderBaseline=api.orderContentKey(st);
    if(!api.saveState())throw new Error('記録は保存しましたが端末の下書きを更新できません');
    renderOrder();toast(conflict?'競合した内容を別プランに保存しました':'記録に保存しました');
    return saved;
  }finally{busy=false;}
}
async function save(){
  try{
    if(get().currentSavedOrderId){
      $('saveChoiceTitle').textContent='プランを保存';
      $('saveChoiceGame').textContent=`${get().planName||'想定1'}　${get().game.opponent||'対戦相手未定'}\n上書きしても確定は維持されます。`;
      $('saveChoiceModal').hidden=false;document.body.classList.add('save-choice-open');
    }else await persist();
  }catch(e){failed(e);}
}
async function openPlan(match,plan,copy=false,other=false,blank=false){
  if(api.hasUnsavedOrderChanges() && !openPending){
    openPending=()=>openPlan(match,plan,copy,other,blank);
    $('newGameTitle').textContent='作成中の内容を保存して開きますか？';
    $('newGameSummary').textContent=get().game.opponent||get().planName||'作成中';
    $('newGameError').hidden=true;$('newGameModal').hidden=false;
    $('newGameSaveBtn').textContent='保存して開く';$('newGameDiscardBtn').textContent='保存せず開く';
    document.body.classList.add('save-choice-open');return;
  }
  const v=(await library.get(match))?.value,p=v?.plans.find(x=>x.id===plan&&!x.deleted);
  if(!p||v.deleted)throw new Error('プランが見つかりません');
  const next=api.normalizeState(sharedGame(p,v));
  next.seasonId=sid();next.matchId=other?uid():match;next.selectedInning=0;next.sourceGame=other?'':gameKey(v.game);
  next.planName=copy?`想定${v.plans.length+1}`:p.name;
  if(other){next.game={date:today(),place:'',start:'',opponent:'',format:'時間制',limit:'',innings:next.game.innings};next.planName='想定1';}
  next.currentSavedOrderId=copy?'':p.id;next.currentSavedOrderKey=copy?'':api.saveKey(next);next.planStamp=copy?'':p.stamp;
  next.newOrderBaseline=copy?'':api.orderContentKey(next);
  await flushRoster();reset();api.replaceDraft(next);reset();api.render();window.scrollTo(0,0);
  toast(copy?'複製しました':'読み込みました');
  if(blank){resetPlanProgress();api.openSettings();}
}
function cancelOpen(){
  openPending=null;
  $('newGameTitle').textContent='作成中のオーダーを保存しますか？';
  $('newGameSaveBtn').textContent='保存して作成';$('newGameDiscardBtn').textContent='保存せず作成';
}
async function handleOpen(save){
  if(!openPending)return false;
  if(save)await persist();
  await openPending();cancelOpen();$('newGameModal').hidden=true;document.body.classList.remove('save-choice-open');return true;
}

function sharedGame(p,v){
  const state=structuredClone(p.state);
  for(const key of commonKeys)state.game[key]=v.game[key]??'';
  return state;
}
function summaryTitle(g){
  return `${dateText(g.date)} ${g.start||''}　vs ${g.opponent||'未定'}${g.gameNumber?' ・ 第'+g.gameNumber+'試合':''}`;
}
function action(id,text,extra=''){return `<button type="button" data-action="${id}" ${extra}>${text}</button>`;}
function planRow(p,v,i){
  const adopted=v.final===p.id;
  return `<section class="choice-row" data-plan="${h(p.id)}" ${trash?'':`data-history-id="${h(p.id)}"`}>
    <div class="row-actions">${!trash?`<input aria-label="比較・共有に選択" type="checkbox" data-check="${h(p.id)}" ${selectedPlans.has(p.id)?'checked':''}>`:''}
    <strong>${h(nameOf(p))}</strong><span class="state-pill ${adopted?'chosen':''}">${trash?'削除済み':adopted?'確定':'作成中'}</span>
    ${trash?action('restore','復元'):action('open','開く','class="accent" data-history-action="load"')}</div>
    <div class="history-meta">${h(api.formatSavedAt(p.updated))}</div>
    ${trash?'':`<div class="row-actions">${action('copy','複製')}${action('adopt',adopted?'確定解除':'確定')}${action('share','共有')}${action('details','詳細・編集')}</div>
      <div class="plan-detail" hidden>
      <div class="row-actions"><input aria-label="プラン名を編集" value="${h(p.name)}" maxlength="50">${action('rename','変更')}</div>
      <div class="row-actions">${action('up','↑ 上へ',i===0?'disabled':'')}${action('down','↓ 下へ',i===v.plans.length-1?'disabled':'')}${action('remove','削除','class="danger"')}</div><div class="roster-summary"></div></div>`}
    </section>`;
}
function drawCards(){
  const query=canonicalName($('historySearch').value).replace(/[.\/-]/g,'');
  const month=$('monthFilter').value,stage=$('stageFilter').value,period=$('periodFilter').value;
  const signature=JSON.stringify([sid(),query,month,stage,period,sort,trash]);
  if(lastFilter!==signature){page=0;lastFilter=signature;}
  const rows=cards.filter(c=>{
    const {date='',start,opponent,tournament,place}=c.game;
    if(c.deleted)return trash;
    const active=c.plans.filter(p=>Boolean(p.deleted)===trash);
    const search=canonicalName([date,start,opponent,tournament,place,...active.map(p=>p.name)].join(' ')).replace(/[.\/-]/g,'');
    return active.length&&(!query||search.includes(query))&&(!month||date.slice(5,7)===month)
      &&(!period||(period==='next'?date>=today():date<today()))
      &&(!stage||trash||active.some(p=>(c.final===p.id)===(stage==='final')));
  });
  const when=c=>[c.game.date,c.game.start||'99:99'].join(' ');
  rows.sort((a,b)=>sort==='updated'?b.updated.localeCompare(a.updated):(sort==='dateAsc'?1:-1)*when(a).localeCompare(when(b))||b.updated.localeCompare(a.updated));
  const total=rows.length,pages=Math.max(1,Math.ceil(total/12));
  page=Math.min(page,pages-1);
  $('historyCount').textContent=`${total}試合`;
  $('historyList').innerHTML=rows.slice(page*12,page*12+12).map(c=>{
    const list=c.plans.filter(p=>c.deleted||Boolean(p.deleted)===trash),open=c.id===expanded;
    const adopted=list.find(p=>p.id===c.final);
    return `<article class="history-item match-card" data-match="${h(c.id)}">
      <button type="button" class="history-summary" data-action="toggle" aria-expanded="${open}">
        <span><b>${h(summaryTitle(c.game))}</b>
        <small>${h([c.game.tournament,c.game.place,`${list.length}プラン`,adopted?`${adopted.name} 確定`:'作成中',c.conflict?'競合コピー':'',c.unclassified?'未分類（試合）':''].filter(Boolean).join(' ・ '))}</small>
        <small>更新 ${h(api.formatSavedAt(c.updated))} ・ ${h(library.syncLabel(c))}</small></span>
        <span class="history-chevron">${open?'▲':'▼'}</span>
      </button>
      ${open&&c.deleted?`<div class="history-expanded row-actions">${action('restoreMatch','試合を復元')}</div>`:open?`<div class="history-expanded">${list.map((p,i)=>planRow(p,{plans:list,final:c.final},i)).join('')}
      ${trash?'':`<div class="row-actions">${action('add','＋ 新しい案')}${action('compare','比較')}${action('shareGroup','まとめて共有')}</div><small>未選択なら全プランが対象です。</small>
      <div class="row-actions">${adopted?action('exportAdopted','確定案JSON')+action('shareAdopted','確定案を共有'):''}${action('deleteMatch','試合を削除','class="danger"')}</div>`}</div>`:''}</article>`;
  }).join('')||`<div class="history-empty">${trash?'ごみ箱は空です':cards.length?'該当する試合はありません':'最初の試合を保存すると、ここに表示されます'}</div>`;
  $('pager').innerHTML=pages>1?`${action('prev','前へ',page?'':'disabled')}<span>${page+1} / ${pages}</span>${action('next','次へ',page+1<pages?'':'disabled')}`:'';
  toggle('trashBtn',trash);
}
function history(mode){
  sort=mode;drawConflicts().catch(failed);
  const id=sid(),req=++token;
  if(scopeLoaded===id){drawCards();return;}
  library.list(id).then(rows=>{
    if(req!==token||id!==sid())return;
    cards=rows;scopeLoaded=id;
    if($('historyList').contains(document.activeElement)&&document.activeElement.matches('input[maxlength]'))return;
    drawCards();
  }).catch(failed);
}
async function mutate(match,pid,op,button){
  const expected=cards.find(c=>c.id===match)?.plans.find(p=>p.id===pid)?.stamp;
  const newName=button.closest('.choice-row')?.querySelector('input[maxlength]')?.value.trim();
  if(op==='rename'&&!newName)return toast('プラン名を入力してください');
  if(op==='remove'&&!button.dataset.sure){
    button.textContent='もう一度で削除';button.dataset.sure='1';
    setTimeout(()=>{button.textContent='削除';delete button.dataset.sure;},4000);return;
  }
  let updatedPlan;
  await library.edit(match,sid(),v=>{
    const i=v.plans.findIndex(p=>p.id===pid),p=v.plans[i];
    if(!p || p.stamp!==expected)throw new Error('別の更新があります。試合を開き直してください。');
    if(op==='up'||op==='down'){
      const active=activePlans(v),other=active[active.indexOf(p)+(op==='up'?-1:1)];
      if(!other)return null;
      const j=v.plans.indexOf(other);[v.plans[i],v.plans[j]]=[other,p];
    }else if(op==='adopt')v.final=v.final===pid?'':pid;
    else if(op==='rename'){p.name=newName;p.state.planName=newName;}
    else if(op==='remove'||op==='restore'){
      p.deleted=op==='remove'?now():null;
      if(v.final===pid)v.final='';
    }else return null;
    v.updated=now();
    if(!['adopt','up','down'].includes(op)){
      p.updated=v.updated;p.stamp=uid();p.state.planStamp=p.stamp;
    }
    updatedPlan=p;
    return v;
  });
  if(updatedPlan&&get().matchId===match&&get().currentSavedOrderId===pid){
    const st=get(),clean=!api.hasUnsavedOrderChanges();
    if(updatedPlan.deleted){
      st.currentSavedOrderId='';st.currentSavedOrderKey='';st.planStamp='';st.newOrderBaseline='';
    }else{
      st.planStamp=updatedPlan.stamp;st.planName=updatedPlan.name;
      if(clean)st.newOrderBaseline=api.orderContentKey(st);
    }
    api.saveState();renderOrder();
  }
  if(op==='remove'||op==='restore')toast(op==='remove'?'ごみ箱に移動しました':'復元しました');
  $('comparison').hidden=true;
}
function compare(plans,inning=1,only=false,focus=1){
  const max=Math.max(...plans.map(p=>p.state.game.innings));
  const compact=window.innerWidth<760;
  const visible=compact?[plans[0],plans[focus]]:plans;
  const snapshots=visible.map(p=>inning>p.state.game.innings?null:api.inningSnapshot(p.state,inning));
  const lines=snapshots.map((s,i)=>s?.lineup.filter(pid=>!api.isPlayerAbsentIn(visible[i].state,pid))||[]);
  const rows=[];
  for(let slot=0;slot<Math.max(...lines.map(l=>l.length));slot++){
    const values=lines.map((l,i)=>{
      const id=l[slot],st=visible[i].state;
      if(!id)return '—';
      const prev=inning>1?api.inningSnapshot(st,inning-1).lineup[slot]:null;
      return `${api.playerNumberIn(st,id)?'#'+api.playerNumberIn(st,id)+' ':''}${api.displayNameIn(st,id)}　${api.posShort(snapshots[i].positions[id])}${prev&&prev!==id?'（交代）':''}`;
    });
    const signature=values.map((v,i)=>lines[i][slot]+'|'+v);
    rows.push({label:slot+1,values,signature});
  }
  const bench=visible.map((p,i)=>snapshots[i]?p.state.players.filter(x=>!api.isPlayerAbsentIn(p.state,x.id)&&snapshots[i].positions[x.id]==='B').map(x=>api.displayNameIn(p.state,x.id)).join('、')||'なし':'—');
  rows.push({label:'控',values:bench,signature:bench});
  const diff=rows.filter(r=>new Set(r.signature).size>1);
  currentCompare={plans,inning,only,focus};
  $('comparison').hidden=false;
  $('comparison').innerHTML=`<div class="row-actions"><strong>比較　${diff.length}か所の違い</strong>${action('closeCompare','閉じる')}</div>
    <div class="row-actions"><select id="compareInning" aria-label="比較する回">${Array.from({length:max},(_,i)=>`<option value="${i+1}" ${i+1===inning?'selected':''}>${i+1}回</option>`).join('')}</select>
    ${compact&&plans.length>2?`<select id="compareFocus" aria-label="比較するプラン">${plans.slice(1).map((p,i)=>`<option value="${i+1}" ${focus===i+1?'selected':''}>${h(p.name)}</option>`).join('')}</select>`:''}
    <label><input type="checkbox" id="diffOnly" ${only?'checked':''}> 差分のみ</label></div>
    <div class="compare-scroll"><table><thead><tr><th>順</th>${visible.map(p=>`<th>${h(p.name)}</th>`).join('')}</tr></thead><tbody>${(only?diff:rows).map(r=>`<tr><th>${r.label}</th>${r.values.map((v,i)=>`<td class="${r.signature[i]!==r.signature[0]?'different':''}">${h(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  on('compareInning','change',e=>compare(plans,+e.target.value,only,focus));
  on('diffOnly','change',e=>compare(plans,inning,e.target.checked,focus));
  if($('compareFocus'))on('compareFocus','change',e=>compare(plans,inning,only,+e.target.value));
}
async function handleHistory(event){
  const b=event.target.closest('[data-action]');
  if(!b)return;
  const op=b.dataset.action,match=b.closest('[data-match]')?.dataset.match,pid=b.closest('[data-plan]')?.dataset.plan;
  if(op==='prev'||op==='next'){page+=op==='prev'?-1:1;drawCards();$('historySearch').scrollIntoView({block:'center'});return;}
  if(op==='closeCompare'){$('comparison').hidden=true;currentCompare=null;return;}
  if(op==='toggle'){
    expanded=expanded===match?'':match;selectedPlans.clear();drawCards();return;
  }
  const record=await library.get(match),v=record?.value;
  if(!v)throw new Error('試合を再度開いてください');
  if(op==='deleteMatch'||op==='restoreMatch'){
    const remove=op==='deleteMatch';
    if(remove&&!confirm('全プランを含む試合をごみ箱に移しますか？'))return;
    await library.edit(match,sid(),current=>{
      if(!!current.deleted===remove)throw new Error('試合の状態が変わりました。');
      return {...current,deleted:remove?now():null,updated:now()};
    },false,!remove);
    if(remove&&get().matchId===match){
      Object.assign(get(),{matchId:uid(),currentSavedOrderId:'',currentSavedOrderKey:'',planStamp:'',newOrderBaseline:''});
      api.saveState();
    }
    expanded='';selectedPlans.clear();history(sort);return;
  }
  if(v.deleted)throw new Error('削除された試合です。');
  const plans=activePlans(v),p=plans.find(x=>x.id===pid);
  if(op==='exportAdopted'||op==='shareAdopted'){
    const chosen=plans.find(x=>x.id===v.final);
    if(!chosen)throw new Error('確定プランを指定してください。');
    const st=sharedGame(chosen,v);
    if(op==='shareAdopted')return coach.show([{...st,planName:chosen.name,adopted:true}]);
    const payload={schemaVersion:3,seasonId:record.scope,matchId:match,scoreMatchId:null,planId:chosen.id,
      planName:chosen.name,game:st.game,players:st.players.map(({id,nickname,number})=>({playerId:id,scorePlayerId:null,nickname,number})),
      innings:Array.from({length:st.game.innings},(_,i)=>({inning:i+1,...api.inningSnapshot(st,i+1)}))};
    api.downloadBlob(new Blob([JSON.stringify(payload,null,2)],{type:'application/json'}),'adopted-'+match+'.json');return;
  }
  const selected=plans.filter(x=>!selectedPlans.size||selectedPlans.has(x.id));
  if(op==='open'||op==='copy'||op==='add'){
    await openPlan(match,pid||plans[0].id,op!=='open',false,op==='add');
  }else if(op==='details'){
    const box=b.closest('.choice-row').querySelector('.plan-detail');
    box.hidden=!box.hidden;
    box.querySelector('.roster-summary').innerHTML=api.historyDetailHtml(p.state);
  }else if(op==='share'||op==='shareGroup'){
    coach.show((op==='share'?[p]:selected).map(x=>({...sharedGame(x,v),planName:x.name,adopted:v.final===x.id})));
  }else if(op==='compare'){
    if(selected.length<2)return toast('2つ以上のプランを選べます');
    compare(selected);$('comparison').scrollIntoView({block:'start'});
  }else await mutate(match,pid,op,b);
}
async function plansMenu(){
  const id=get().matchId;
  const record=id?await library.get(id):null;
  if(id!==get().matchId)return;
  const plans=record&&!record.value.deleted?activePlans(record.value):[];
  $('planActions').innerHTML=`<div class="row-actions">${plans.map(p=>`<button data-open="${h(p.id)}">${record.value.final===p.id?'✓ ':''}${h(p.name)}</button>`).join('')}</div>
    <div class="row-actions"><button id="duplicatePlan">現在案を複製</button><button id="newVariant">＋ 新しい案</button><button id="managePlans">管理・比較</button></div>`;
}
function resetPlanProgress(){
  const st=get();st.selectedInning=0;st.inningCheckpoints=[];st.defenseChanges={};st.lineupByInning={};
  api.ensureStructures();api.saveState();api.render();
}
async function variant(blank){
  if(api.hasUnsavedOrderChanges()||!get().currentSavedOrderId)await persist();
  const st=structuredClone(get()),v=(await library.get(st.matchId)).value;
  st.planName=`想定${v.plans.length+1}`;st.currentSavedOrderId='';st.currentSavedOrderKey='';st.planStamp='';st.newOrderBaseline='';
  reset();api.replaceDraft(st);reset();
  if(blank)resetPlanProgress();
  api.openSettings();
}

const locations=[[50,53],[50,87],[80,61],[67,37],[20,61],[33,37],[17,17],[50,10],[83,17]];
function renderOrder(){
  const st=get(),n=api.activeInning(),snap=api.inningSnapshot(st,n);
  $('seasonBtn').textContent=teamLabel(currentRoster||st.team);
  $('planBtn').textContent=(st.planName||'想定1')+' ▾';
  $('planBtn').title='プラン切替・複製・比較';
  const card=document.querySelector('.order-card');
  card.hidden=field;$('diamondPanel').hidden=!field;
  toggle('fieldView',field);toggle('lineView',!field);
  const values=new Map();
  for(const p of st.players){
    const pos=snap.positions[p.id];
    if(pos!=='B'&&!api.isPlayerAbsentIn(st,p.id))values.set(pos,p);
  }
  const missing=locations.map((_,i)=>String(i+1)).filter(k=>!values.has(k));
  $('fieldNotice').textContent=missing.length?'未配置　'+missing.map(api.posShort).join('・'):'';
  $('fieldNotice').hidden=!missing.length;
  $('copyRange').hidden=!st.selectedInning;
  $('copyPrev').disabled=n===1;
  const options=Array.from({length:st.game.innings},(_,i)=>`<option value="${i+1}">${i+1}回</option>`).join('');
  if($('copyRange').dataset.source!==`${n}-${st.game.innings}`){
    $('copyRange').dataset.source=`${n}-${st.game.innings}`;
    for(const k of ['rangeFrom','rangeTo'])$(k).innerHTML=options;
    $('rangeFrom').value=String(Math.min(n+1,st.game.innings));$('rangeTo').value=String(st.game.innings);
  }
  if(!field)return;
  const prev=n>1?api.inningSnapshot(st,n-1):null;
  const posCard=(pos,x,y)=>{
    const p=values.get(pos),name=p?api.displayNameIn(st,p.id):'未配置';
    const active=p&&api.selectDefense()===p.id;
    return `<button class="fielder ${p?'':'vacant'} ${prev&&p&&prev.positions[p.id]!==pos?'changed':''}" style="left:${x}%;top:${y}%" data-pos="${pos}" data-pid="${h(p?.id||'')}" aria-pressed="${!!active}">
      <small>${api.posShort(pos)} ${p?.number?'#'+h(p.number):''}</small><strong>${h(name)}</strong></button>`;
  };
  $('diamondPanel').innerHTML=`<div class="diamond" aria-label="${n}回の守備配置"><div class="infield"></div>
    ${locations.map(([x,y],i)=>posCard(String(i+1),x,y)).join('')}${st.settings.dhEnabled?posCard('DH',83,86):''}</div>
    <p class="tiny-note">${n}回　守備を2人選んで入れ替え</p>
    <div class="row-actions">${st.players.filter(p=>snap.positions[p.id]==='B'&&!api.isPlayerAbsentIn(st,p.id)).map(p=>`<button data-pid="${h(p.id)}" aria-pressed="${api.selectDefense()===p.id}">控 ${h(p.nickname)} ${h(p.number||'')}</button>`).join('')}</div>`;
}
function onField(e){
  const target=e.target.closest('[data-pid]');if(!target)return;
  const {pid,pos}=target.dataset,first=api.selectDefense(),st=get(),n=api.activeInning();
  const lineup=api.inningSnapshot(st,n).lineup;
  if(!pid){
    if(!first)return toast('先に配置する選手を選んでください');
    if(st.battingMode==='nine'&&!lineup.includes(first))return toast('出場選手と交代してください');
    api.setPosition(first,pos,n);api.resetSelection();api.saveState();api.render();return;
  }
  if(first&&st.battingMode==='nine'&&lineup.includes(first)!==lineup.includes(pid)){
    api.resetSelection();api.handlePlayerTap(first);api.handlePlayerTap(pid);return;
  }
  api.handleDefenseTap(pid);
}
function attachDrag(){
  const root=$('orderList');
  root.addEventListener('pointerdown',e=>{
    const handle=e.target.closest('[data-batter]');
    if(!handle||get().selectedInning||api.busy()||!e.isPrimary||e.button!==0)return;
    e.stopPropagation();e.preventDefault();handle.setPointerCapture(e.pointerId);
    drag={handle,id:handle.dataset.batter,pointer:e.pointerId,from:e.clientY};
  });
  const finish=(e,commit)=>{
    if(!drag||e.pointerId!==drag.pointer)return;
    const {id,row}=drag;drag=null;row?.classList.remove('drop-target');
    if(!commit||get().selectedInning||!row)return;
    const other=row.querySelector('[data-batter]').dataset.batter;
    if(api.swapInitialOrder(id,other)){api.resetSelection();api.saveState();api.render();}
  };
  root.addEventListener('pointermove',e=>{
    if(!drag||drag.pointer!==e.pointerId||Math.abs(e.clientY-drag.from)<5)return;
    drag.row?.classList.remove('drop-target');
    drag.row=document.elementFromPoint(e.clientX,e.clientY)?.closest('#orderList .order-row');
    drag.row?.classList.add('drop-target');
    if(e.clientY<105||e.clientY>innerHeight-85)window.scrollBy(0,e.clientY<105?-12:12);
  });
  root.addEventListener('pointerup',e=>finish(e,true));
  root.addEventListener('pointercancel',e=>finish(e,false));
  root.addEventListener('lostpointercapture',e=>finish(e,false));
}

async function drawConflicts(){
  const box=$('archiveConflicts');
  if(!box)return;
  const conflicts=await library.conflicts();
  box.hidden=!conflicts.length;
  box.innerHTML=conflicts.map(({key,scope,value:v})=>`<div class="tools-box" data-conflict="${h(key)}">
    <strong>競合コピー　${h(scope==='directory'?teamLabel(v):summaryTitle(v.game))}</strong>
    <p>共有先は変更されていません。端末の内容を別の記録にできます。</p>
    <div class="row-actions"><button data-choice="copy">別に保存</button><button data-choice="remote">共有先を使う</button></div></div>`).join('');
}
async function migrateLegacy(data,owner){
  const result=await window.SkyMigration.migrate(library,{schemaVersion:data.library?2:1,owner,draft:data.state,records:data.library||[],history:data.history||[]},api.normalizeSavedOrder);
  scopeLoaded='';historyRefresh();
  return result;
}
async function manualMigration(){
  if(cloud&&(!connected||library.cloud!==cloud))throw new Error('アカウントの同期が完了してから移行してください。');
  const remote=connected?cloud:null;
  const old=await window.SkyMigration.readV2();
  const local=old.records||[],history=[...api.loadOld(),...JSON.parse(localStorage.getItem('skyImportV2')||'[]')];
  if(remote&&old.owner&&old.owner!==remote.owner)throw new Error('別アカウントの旧記録は取り込めません。');
  const records=remote?await remote.legacy():[];
  if(remote&&remote!==cloud)throw new Error('共有先が変わりました。');
  const tally=rows=>rows.filter(r=>r.scope==='directory').length+'年度・'+rows.filter(r=>r.scope!=='directory').length+'試合・'+rows.reduce((n,r)=>n+(r.value.plans?.length||0),0)+'案';
  if(!confirm(`旧データをバックアップして取り込みます。\n端末　${tally(local)}、旧履歴${history.length}件\n共有先　${tally(records)}\n所属不明は未分類、違いがある同一IDは競合コピーに残します。`))return;
  const result=[];
  for(const input of [{...old,records:local,history,draft:localStorage.getItem('skyDraftV2')},{records,owner:remote?.owner}]){
    if(!input.records.length&&!input.history?.length)continue;
    result.push(await window.SkyMigration.migrate(library,{...input,schemaVersion:2},api.normalizeSavedOrder));
  }
  $('migrationResult').textContent=result.map(r=>`照合 ${r.plans}案・追加 ${r.created}件・取込済 ${r.skipped+r.duplicate}件・競合 ${r.conflict}件・未分類 ${r.unknown}件`).join(' / ')||'旧記録はありません。';
  scopeLoaded='';await refreshSeasons();historyRefresh();
}
function historyRefresh(){if(api.tab()==='history')history(sort);}
async function received(entries,before){
  const id=sid();
  const samePlan=seasonId(before)===id&&before.matchId===get().matchId&&before.currentSavedOrderId===get().currentSavedOrderId;
  const keepField=field&&samePlan;
  if(!samePlan||api.orderContentKey(before)!==api.orderContentKey(get())){reset();field=keepField;}
  if(samePlan&&!entries.length&&(connected||get().seasonId))return;
  scopeLoaded='';
  try{
    // A first cloud login may supply a v10 roster before a directory exists.
    if(cloud&&!connected&&(!(await library.raw(id))||(await library.raw(id)).seed)){
      const roster=teamRecord(get());
      await library.edit(id,'directory',(v,seed)=>!v||seed?roster:null,true);
    }
    if(entries.length)await migrateLegacy({history:entries,state:get()});
    if(!cloud&&!(await library.raw(id)))await library.edit(id,'directory',()=>teamRecord(get()));
    await refreshSeasons();
    if(connected)await library.connect(cloud,id);
  }catch(e){failed(e);}
}
async function importBackup(records,draft,validate,conflicts=[]){
  if(!Array.isArray(records))throw new Error('バックアップを確認してください。');
  if(!confirm(`${records.length}件の年度・試合記録を別の年度として復元します。現在の下書きも保持します。`))return;
  const copies=structuredClone(records);
  const directory=copies.find(r=>r.id===seasonId(draft)&&r.scope==='directory');
  if(directory)directory.value.draft=draft;
  await library.restore(copies,st=>validate({schema:1,state:st,history:[]}),conflicts);
  await refreshSeasons();toast('年度一覧に復元しました');
}
async function boot(){
  const st=get(),id=sid();
  if(!await library.raw('migratedLocal','meta')){
    const old=await window.SkyMigration.readV2();
    const history=[...api.loadOld(),...JSON.parse(localStorage.getItem('skyImportV2')||'[]'),...JSON.parse(localStorage.getItem('skyImportV3')||'[]')];
    if(old.records?.length||history.length){
      await window.SkyMigration.migrate(library,{schemaVersion:2,...old,history,draft:localStorage.getItem('skyDraftV2')||localStorage.getItem('lineupPlannerV10OrderInlineGame')},api.normalizeSavedOrder);
    }
    if(localStorage.getItem('skyRosterPending')===id)localStorage.setItem('skyRosterPendingV3',id);
    await library.meta('migratedLocal',true);
  }
  if(!await library.raw(id))await library.edit(id,'directory',()=>teamRecord(st),!api.workspaceHadExisting);
  if(st.currentSavedOrderId&&!st.matchId){
    const card=(await library.list(id)).find(c=>c.plans.some(p=>p.id===st.currentSavedOrderId));
    if(card){
      const p=(await library.get(card.id)).value.plans.find(x=>x.id===st.currentSavedOrderId);
      st.matchId=card.id;st.planStamp=p.stamp;st.newOrderBaseline=api.orderContentKey(p.state);
      api.saveState();
    }
  }
  await recoverRoster();reset();
}
async function recoverRoster(){
  const pending=localStorage.getItem('skyRosterPendingV3');
  if(pending===sid()){
    try{await flushRoster(true);}
    catch(error){if(error.code!=='missing-body')throw error;}
  }
  await refreshSeasons();
}
function init(){
  $('seasonTools').insertAdjacentHTML('afterend','<div id="archiveConflicts" hidden></div>');
  click('migrateRecords',manualMigration);
  click('saveBeforeMigration',async()=>{
    const result=await library.raw('lastMigration','meta');
    if(!result)return toast('この端末に移行前データはありません');
    const data=await library.raw(result.key,'meta');
    api.downloadBlob(new Blob([JSON.stringify({format:'lineup-migration',data})],{type:'application/json'}),'lineup-before-migration.json');
  });
  click('archiveConflicts',async e=>{
    const choice=e.target.dataset.choice;
    if(!choice)return;
    if(choice==='remote'&&!confirm('端末の競合コピーを削除して共有先を使いますか？'))return;
    await library.resolve(e.target.closest('[data-conflict]').dataset.conflict,choice==='copy');
    await drawConflicts();
  });
  click('seasonTools',async e=>{
    const id=e.target.dataset.seasonRestore;
    if(!id)return;
    await library.edit(id,'directory',v=>({...v,deleted:null}),false,true);
    await refreshSeasons();drawSeasons();
  });
  $('monthFilter').innerHTML='<option value="">全月</option>'+Array.from({length:12},(_,i)=>`<option value="${String(i+1).padStart(2,'0')}">${i+1}月</option>`).join('');
  for(const id of ['stageFilter','periodFilter','monthFilter'])on(id,'change',()=>history(sort));
  click('seasonBtn',async()=>{await ready;api.switchTab('history');$('seasonSelect')?.focus({preventScroll:true});});
  click('createMatch',()=>api.requestNewOrder());
  click('trashBtn',()=>{trash=!trash;expanded='';selectedPlans.clear();$('comparison').hidden=true;history(sort);});
  click('copyLast',async()=>{
    const latest=(await library.list(sid())).filter(c=>!c.deleted&&activePlans(c).length).sort((a,b)=>b.updated.localeCompare(a.updated))[0];
    if(!latest)return toast('保存したプランがありません');
    const p=activePlans(latest).sort((a,b)=>b.updated.localeCompare(a.updated))[0];await openPlan(latest.id,p.id,true,true);
  });
  for(const id of ['pager','historyList','comparison'])click(id,handleHistory);
  on('historyList','change',e=>{const key=e.target.dataset.check;if(key){if(e.target.checked)selectedPlans.add(key);else selectedPlans.delete(key);}});
  click('planBtn',async()=>{$('planActions').hidden=!$('planActions').hidden;if(!$('planActions').hidden)await plansMenu();});
  click('planActions',async e=>{
    const btn=e.target.closest('button');if(!btn)return;
    if(btn.dataset.open)await openPlan(get().matchId,btn.dataset.open);
    if(btn.id==='duplicatePlan'||btn.id==='newVariant')await variant(btn.id==='newVariant');
    if(btn.id==='managePlans'){expanded=get().matchId||'';api.switchTab('history');}
  });
  click('retiredPlayers',async e=>{
    const id=e.target.dataset.return;if(!id)return;
    let player;
    await library.edit(sid(),'directory',v=>{
      player=v.retired.find(p=>p.id===id);
      if(!player)return null;
      v.retired=v.retired.filter(p=>p.id!==id);if(!v.players.some(p=>p.id===id))v.players.push(player);return v;
    });
    const st=get();
    if(player&&!st.players.some(p=>p.id===id)){st.players.push(player);st.battingOrder.push(id);st.startPositions[id]='B';api.ensureStructures();api.saveState();api.render();}
    await refreshSeasons();
  });
  click('undoBtn',()=>travel(past,future));click('redoBtn',()=>travel(future,past));
  click('lineView',()=>{field=false;api.resetSelection();api.render();});
  click('fieldView',()=>{field=true;api.resetSelection();renderOrder();});
  click('diamondPanel',onField);
  click('copyPrev',api.resetCurrentDefense);
  click('applyRange',()=>{
    const a=+$('rangeFrom').value,b=+$('rangeTo').value;
    if(a>b)return toast('開始回と終了回を確認してください');
    const snapshot=api.inningSnapshot(get(),api.activeInning());
    api.editInningSnapshot(a,row=>Object.assign(row,snapshot),b);
    api.resetSelection();api.saveState();api.render();toast(`${a}〜${b}回に反映しました`);
  });
  attachDrag();
  window.addEventListener('pagehide',()=>flushRoster().catch(failed));
  document.addEventListener('visibilitychange',()=>{if(document.hidden)flushRoster().catch(failed);});
  window.addEventListener('resize',()=>{
    if(currentCompare&&!$('comparison').hidden){
      const {plans,inning,only,focus}=currentCompare;compare(plans,inning,only,focus);
    }
  });
  window.addEventListener('online',()=>recoverRoster().catch(failed));
  ready=boot();return ready;
}
return {init,received,failed,migrateLegacy,
  restoreMigration:async(data)=>{
    if(data.owner&&data.owner!==library.cloud?.owner)throw new Error('同じアカウントで同期してから復元してください。');
    await window.SkyMigration.migrate(library,data,api.normalizeSavedOrder);
    scopeLoaded='';historyRefresh();await refreshSeasons();
  },conflicts:()=>library.conflicts(),renderOrder,renderRetired,rosterChanged,retire,duplicatePlayer,history,save,persist,reset,fresh,saved,cloudStatus,setCloud,
  backup:async(omitted)=>{
    await flushRoster();
    if(localStorage.getItem('lineupCloudEnabled')==='1'&&(!library.cloud||!navigator.onLine)){
      if(!confirm('未同期の年度が含まれない場合があります。端末にある記録だけを書き出しますか？'))throw new Error('バックアップを中止しました');
    }
    const records=await library.backup(omitted);
    if(omitted?.length&&!confirm('未取得の記録が'+omitted.length+'件あります。未同期の内容を含む端末内の記録だけを保存しますか？'))throw new Error('バックアップを中止しました');
    return records;
  },importBackup,share:()=>coach.show([get()]),cancelOpen,handleOpen,
  get busy(){return busy||!!drag;}};

};
