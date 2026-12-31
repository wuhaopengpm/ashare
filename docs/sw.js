// Scope is the Pages project only. Store a complete, versioned shell, never stream data or quotes.
const version='ashare-shell-58ba730ce1aafedc';
const root=new URL(self.registration.scope);
const shell=["./", "static/live/mark.svg", "static/live/desk.js?v=444bb0c72a36", "static/live/market.js?v=6f9c1d7839a7", "static/live/trend.js?v=7f44d78773be", "static/live/style.css?v=deb81b91225f"].map(path=>new URL(path,root).href);
self.addEventListener('install',event=>{
 event.waitUntil((async()=>{
  const cache=await caches.open(version);
  await cache.addAll(shell.map(url=>new Request(url,{cache:'reload',credentials:'omit',redirect:'error'})));
  // Mobile tabs often stay open indefinitely. Activate only after all assets are cached.
  await self.skipWaiting();
 })());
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
 const key=request.mode==='navigate'&&['','index.html','history.html'].includes(file)?shell[0]:url.href;
 if(!shell.includes(key))return;
 event.respondWith((async()=>{
  const cached=await (await caches.open(version)).match(key);
  return cached||fetch(request);
 })());
});
