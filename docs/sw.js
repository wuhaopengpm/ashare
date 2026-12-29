// Scope is the Pages project only. Store a complete, versioned shell, never stream data or quotes.
const version='ashare-shell-498067e2754295db';
const root=new URL(self.registration.scope);
const shell=["./", "static/live/mark.svg", "static/live/desk.js?v=1d07b7c727a1", "static/live/market.js?v=284d746defbd", "static/live/style.css?v=a8d104f5ba0f"].map(path=>new URL(path,root).href);
self.addEventListener('install',event=>{
 event.waitUntil(caches.open(version).then(cache=>cache.addAll(shell.map(url=>
   new Request(url,{cache:'reload',credentials:'omit',redirect:'error'})))));
});
self.addEventListener('activate',event=>{
 event.waitUntil((async()=>{
  for(const key of await caches.keys()){
   if(key.startsWith('ashare-shell-')&&key!==version)await caches.delete(key);
  }
  await self.clients.claim();
 })());
});
self.addEventListener('fetch',event=>{
 const request=event.request;
 if(request.method!=='GET'||!request.url.startsWith(root.href))return;
 const url=new URL(request.url);
 const file=url.pathname.slice(root.pathname.length);
 const key=request.mode==='navigate'&&(file===''||file==='index.html')?shell[0]:url.href;
 if(!shell.includes(key))return;
 event.respondWith((async()=>{
  const cached=await (await caches.open(version)).match(key);
  return cached||fetch(request);
 })());
});
