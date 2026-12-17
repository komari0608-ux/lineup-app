// Shell only. Do not intercept Auth, Firestore, settings, viewer pages or user files.
const cacheName='lineup-shell-20261217-v3';
const shell=[
  'index.html','studio.css?v=3.0','library.js?v=3.0','migration.js?v=3.0',
  'studio.js?v=3.0','coach.js?v=3.0','cloud-sync.mjs?v=2026-12-17-storage-v3',
  'assets/splash-order.png','assets/icons/lineup-mascot-transparent-original.png'
].map(name=>new URL(name,self.registration.scope).href);
self.addEventListener('install',event=>{
  event.waitUntil(caches.open(cacheName).then(cache=>cache.addAll(shell)));
});
self.addEventListener('activate',event=>{
  event.waitUntil((async()=>{
    for(const name of await caches.keys()){
      if(name.startsWith('lineup-shell-')&&name!==cacheName)await caches.delete(name);
    }
    await self.clients.claim();
  })());
});
self.addEventListener('fetch',event=>{
  const req=event.request;
  if(req.method!=='GET')return;
  const url=new URL(req.url);
  if(url.origin!==location.origin)return;
  const page=req.mode==='navigate'&&[self.registration.scope,shell[0]].includes(url.origin+url.pathname);
  const key=page?shell[0]:url.href;
  if(!shell.includes(key))return;
  event.respondWith(fetch(req).catch(async()=>{
    const cached=await (await caches.open(cacheName)).match(key);
    return cached||Response.error();
  }));
});
