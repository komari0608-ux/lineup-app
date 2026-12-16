(function(){
'use strict';
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const enc=new TextEncoder(),bytes=n=>crypto.getRandomValues(new Uint8Array(n));
const base64=b=>{let s='';for(let i=0;i<b.length;i+=8192)s+=String.fromCharCode(...b.subarray(i,i+8192));return btoa(s).replaceAll('/','_').replaceAll('+','-').replaceAll('=','');};
const decode=s=>Uint8Array.from(atob(s.replaceAll('_','/').replaceAll('-','+')),c=>c.charCodeAt(0));
const keyOf=(raw,use)=>crypto.subtle.importKey('raw',raw,'AES-GCM',false,[use]);
const local=/^(localhost|127\.0\.0\.1)$/.test(location.hostname);
const fieldNames=['投','捕','一','二','三','遊','左','中','右'];
async function seal(plans){
  const raw=bytes(32),iv=bytes(12),key=await keyOf(raw,'encrypt');
  const id=Array.from(bytes(32),n=>n.toString(16).padStart(2,'0')).join('');
  const payload=enc.encode(JSON.stringify(plans));
  const value=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:enc.encode(id)},key,payload);
  const cipher=base64(iv)+'.'+base64(new Uint8Array(value));
  if(cipher.length>740000)throw new Error('プラン数を減らして共有してください');
  return {id,cipher,secret:base64(raw)};
}
async function unseal(id,cipher,secret){
  const [iv,data]=cipher.split('.');
  const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:decode(iv),additionalData:enc.encode(id)},await keyOf(decode(secret),'decrypt'),decode(data));
  return JSON.parse(new TextDecoder().decode(plain));
}
// Only rendered names/numbers, on-field positions, reserves and fixture labels.
// No roster IDs, settings, attendance flags, history, other matches or account info.
function project(api,st){
  const {date,start,opponent,place,tournament}=st.game;
  const player=(id,pos)=>({name:api.displayNameIn(st,id),number:api.playerNumberIn(st,id),pos:api.posShort(pos)});
  return {title:st.planName||'想定1',adopted:!!st.adopted,date,start,opponent,place,tournament,
    innings:Array.from({length:st.game.innings},(_,i)=>{
      const s=api.inningSnapshot(st,i+1);
      return {line:s.lineup.filter(id=>!api.isPlayerAbsentIn(st,id)).map(id=>player(id,s.positions[id])),
        bench:st.players.filter(p=>!api.isPlayerAbsentIn(st,p.id)&&s.positions[p.id]==='B').map(p=>player(p.id,'B'))};
    })
  };
}
function badge(p){
  return p?`${p.number?`<span class="number">${esc(p.number)}</span>`:''}${esc(p.name)}`:'—';
}
function field(frame){
  return `<div class="diamond"><div class="infield"></div>${[[50,53],[50,87],[80,61],[67,37],[20,61],[33,37],[17,17],[50,10],[83,17]].map(([x,y],i)=>{
    const p=frame.line.find(q=>q.pos===fieldNames[i]);
    return `<div class="fielder" style="left:${x}%;top:${y}%"><small>${fieldNames[i]} ${p?.number?'#'+esc(p.number):''}</small><strong>${esc(p?.name||'未配置')}</strong></div>`;
  }).join('')}</div>`;
}
function paper(p,inning=0){
  const first=p.innings[inning],frames=p.innings;
  const info=[p.date,p.start,p.place,p.tournament].filter(Boolean).map(esc).join('　');
  const changed=(a,b)=>!a||!b||a.name!==b.name||a.number!==b.number;
  const print=inning<0,frame=first||frames[0];
  const th=print?frames.map((_,i)=>`<th>${i+1}回</th>`).join(''):'<th>守備</th><th>変更</th>';
  const rows=frame.line.map((player,slot)=>{
    const prev=frames[inning-1]?.line[slot],sub=prev&&changed(player,prev);
    const cells=print?frames.map((f,i)=>{
      const v=f.line[slot],last=frames[i-1]?.line[slot],replaced=i&&changed(last,v);
      return `<td class="${i&&(replaced||last?.pos!==v?.pos)?'changed-cell':''}">${replaced?badge(v)+'<br>':''}${esc(v?.pos||'—')}</td>`;
    }).join(''):`<td>${esc(player.pos)}</td><td class="${prev&&(sub||player.pos!==prev.pos)?'changed-cell':''}">${sub?esc(prev.name)+'から交代':prev&&player.pos!==prev.pos?esc(prev.pos)+'→'+esc(player.pos):'―'}</td>`;
    return `<tr><th>${slot+1}</th><td>${badge(player)}</td>${cells}</tr>`;
  }).join('');
  return `<article class="paper"><h2>${esc(p.title)}${p.adopted?' ・ 確定':''}　vs ${esc(p.opponent||'未定')}</h2><p>${info}</p>
    ${print?'':field(frame)}<table><thead><tr><th>順</th><th>選手</th>${th}</tr></thead><tbody>${rows}</tbody></table>
    <p>${print?'初期の':''}控え　${frame.bench.map(badge).join('　')||'なし'}</p>${print?field(frame):''}</article>`;
}
function editor(api,library,cloud){
  const {$}=api;
  let current=[];
  const message=t=>{$('shareResult').textContent=t;};
  const button=(id,title)=>`<button id="${id}">${title}</button>`;
  const run=fn=>async()=>{try{await fn();}catch(e){message(e.message||'共有に失敗しました');}};
  async function links(){
    const localLinks=(await library.get('links','meta')||[]).filter(l=>l.local);
    const records=cloud()?[...await cloud().links(),...localLinks]:localLinks;
    $('ownedLinks').innerHTML=records.map(l=>`<div class="row-actions"><strong>${esc(l.label)}</strong><button data-stop="${esc(l.id)}" data-local="${Boolean(l.local)}">共有停止</button></div>`).join('');
  }
  async function publish(){
    const remote=cloud();
    if(!remote&&!local)throw new Error('設定からGoogleでログインし、同期完了後に発行してください。');
    const {id,cipher,secret}=await seal(current.map(st=>project(api,st)));
    const url=new URL('viewer.html',location.href);url.hash=`${remote?'s':'local'}.${id}.${secret}`;
    const previous=await library.get('links','meta')||[];
    const entry={id,local:!remote,owner:remote?.owner,label:`${current[0].game.date} ${current[0].game.opponent||''} ${current.map(s=>s.planName||'想定1').join('・')}`};
    if(remote)await remote.publish(id,cipher,entry.label);
    else{
      await library.meta('links',[entry,...previous]);
      localStorage.setItem('coach-preview-'+id,cipher);
    }
    $('shareResult').innerHTML=`<p>${remote?'Googleログインとこのリンクで閲覧できます。':'検証用。このブラウザー内でのみ閲覧できます。'}</p><input readonly aria-label="閲覧URL"><div class="row-actions">${button('copyLink','URLコピー')}<a id="openLink" target="_blank" rel="noopener noreferrer">閲覧画面</a>${remote?button('lineLink','LINEで共有'):''}</div>`;
    $('shareResult').querySelector('input').value=url.href;$('openLink').href=url.href;
    $('copyLink').onclick=run(async()=>{await api.copyShareText(url.href);$('copyLink').textContent='コピー済み';});
    if(remote)$('lineLink').onclick=run(async()=>{
      if(navigator.share)await navigator.share({title:'打順・守備',url:url.href});
      else{await api.copyShareText(url.href);$('lineLink').textContent='LINEに貼り付け';}
    });
    await links();
  }
  function show(states){
    current=structuredClone(states);
    $('shareContent').innerHTML=`<p>${current.map(s=>esc((s.adopted?'確定 ・ ':'')+(s.planName||'想定1'))).join(' ／ ')}</p>
      <div class="row-actions">${button('nativeShare','画像・LINE共有')}${button('printView','A4印刷・PDF')}${button('copyOrder','文をコピー')}</div>
      <h3>PNGで保存</h3><div id="pngButtons" class="row-actions">${current.map((s,i)=>`<button data-png="${i}">${esc(s.planName||'想定1')}</button>`).join('')}</div>
      <h3>閲覧専用リンク</h3><small>発行時点の表示名・背番号・試合情報・守備と控えを共有します。共有停止後も保存された画像は残ります。</small>
      <div class="row-actions">${button('issueLink','リンクを発行')}</div><div id="ownedLinks"></div>`;
    message('');$('shareSheet').showModal();links().catch(()=>message('リンク一覧を確認できません'));
    $('issueLink').onclick=run(async()=>{$('issueLink').disabled=true;try{await publish();}finally{$('issueLink').disabled=false;}});
    $('ownedLinks').onclick=async e=>{
      const id=e.target.dataset.stop;if(!id)return;
      try{
        if(e.target.dataset.local==='true'){
          localStorage.removeItem('coach-preview-'+id);
          await library.meta('links',(await library.get('links','meta')||[]).filter(l=>l.id!==id));
        }else{if(!cloud())throw new Error('発行したアカウントでログインしてください');await cloud().revoke(id);}
        await links();message('共有を停止しました。');
      }catch(error){message(error.message);}
    };
    $('copyOrder').onclick=run(async()=>{await api.copyShareText(current.map(st=>api.buildSimpleShareTextForState({...st,outputInnings:true})).join('\n\n'));message('コピーしました');});
    $('printView').onclick=()=>{
      $('printPlans').innerHTML=current.map(st=>paper(project(api,st),-1)).join('');
      $('shareSheet').close();window.print();
    };
    const output=st=>({...st,outputInnings:true,settings:{...st.settings,displayMode:st.settings.displayMode.startsWith('full')?'fullNumber':'nickNumber'}});
    $('pngButtons').onclick=async e=>{
      if(e.target.dataset.png===undefined)return;
      try{
        const st=current[Number(e.target.dataset.png)];
        api.downloadBlob(await api.createOrderImageBlob(output(st)),`${st.game.date}-${st.planName||'想定1'}.png`);
      }catch{message('画像を作成できませんでした');}
    };
    $('nativeShare').onclick=run(async()=>{
      if(current.length===1)return api.shareOrder(output(current[0]));
      const files=await Promise.all(current.map(async(st,i)=>new File([await api.createOrderImageBlob(output(st))],`plan-${i+1}.png`,{type:'image/png'})));
      if(navigator.canShare?.({files}))await navigator.share({files,title:'打順・出場予定'});
      else message('各プランをPNGで保存するか、閲覧専用リンクをLINEに貼り付けてください。');
    });
  }
  $('closeShare').onclick=()=>$('shareSheet').close();
  return {show};
}
async function view(){
  const root=document.getElementById('viewer');
  let generation=0,selected=0,inning=0,plans=[];
  function display(){
    const p=plans[selected];
    root.innerHTML=`<h1>SKY SHARKS　<span>閲覧専用</span></h1><div class="row-actions">${plans.map((q,i)=>`<button data-plan="${i}" aria-pressed="${i===selected}">${esc(q.title)}${q.adopted?' ✓':''}</button>`).join('')}</div>
      <div class="row-actions">${p.innings.map((_,i)=>`<button data-inning="${i}" aria-pressed="${i===inning}">${i+1}回</button>`).join('')}</div>${paper(p,inning)}`;
  }
  root.onclick=e=>{
    if(e.target.dataset.plan!==undefined){selected=+e.target.dataset.plan;inning=0;display();}
    if(e.target.dataset.inning!==undefined){inning=+e.target.dataset.inning;display();}
  };
  const [mode,id,secret]=location.hash.slice(1).split('.');
  function closed(){generation++;plans=[];root.textContent='このリンクは利用できません。共有状態をご確認ください。';}
  if(!/^[a-f0-9]{64}$/.test(id)||!secret)return closed();
  async function receive(cipher){
    const current=++generation;
    if(!cipher)return closed();
    try{const data=await unseal(id,cipher,secret);if(generation===current){plans=data;display();}}
    catch{closed();}
  }
  if(mode==='local'&&local){
    const key='coach-preview-'+id,read=()=>receive(localStorage.getItem(key));
    window.addEventListener('storage',e=>{if(e.key===key)read();});window.addEventListener('pageshow',read);return read();
  }
  if(mode!=='s')return closed();
  const {firebaseClient}=await import('./cloud-sync.mjs?v=2.0');
  const {auth,authSdk,db,dbSdk}=await firebaseClient();
  const ref=dbSdk.doc(db,'coachLinks',id);
  let off;
  // Never continue displaying a cached snapshot after losing the connection.
  // A suspended phone can miss the notification while the browser is asleep.
  function pause(){
    if(!auth.currentUser)return;
    generation++;plans=[];root.textContent='通信と共有状態を確認しています…';
  }
  async function recheck(){
    if(!auth.currentUser||document.hidden)return;
    pause();
    const current=generation;
    try{
      const s=await dbSdk.getDocFromServer(ref);
      if(current===generation)await receive(s.exists()?s.data().cipher:null);
    }catch{if(current===generation)closed();}
  }
  window.addEventListener('offline',pause);
  window.addEventListener('online',recheck);
  window.addEventListener('pageshow',event=>{if(event.persisted)recheck();});
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)recheck();});
  authSdk.onAuthStateChanged(auth,user=>{
    off?.();closed();
    if(!user){
      root.innerHTML='<h1>SKY SHARKS ・ 閲覧専用</h1><button id="viewerLogin">Googleでログインして閲覧</button>';
      document.getElementById('viewerLogin').onclick=()=>authSdk.signInWithPopup(auth,new authSdk.GoogleAuthProvider()).catch(closed);return;
    }
    off=dbSdk.onSnapshot(ref,{includeMetadataChanges:true},s=>{
      if(s.metadata.fromCache){pause();return;}
      receive(s.exists()?s.data().cipher:null);
    },closed);
  });
}
window.SkyCoach=editor;
if(document.getElementById('viewer'))view().catch(()=>{document.getElementById('viewer').textContent='通信とログインを確認してください。';});
})();
