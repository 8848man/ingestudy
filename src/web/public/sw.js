// Ingestudy 서비스 워커: 앱 화면(정적 파일)만 저장해 PC가 꺼져 있어도 화면이 열리게 한다.
// API 응답(카드·답변)은 여기서 저장하지 않는다. 다음 카드와 미전송 답변은 화면(src/web/offline.ts)이 localStorage에 저장한다.
// HTTPS(Tailscale) 또는 localhost에서만 동작한다.
const CACHE = "ingestudy-shell-v2";
const SHELL = ["/study", "/manifest.webmanifest", "/icon.svg"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;
  if (request.mode === "navigate") {
    // 화면은 새 버전을 먼저 받고, PC에 닿지 않으면 저장된 화면을 쓴다.
    // 저장은 폰 학습 화면(`/study`)으로 이동했을 때만 한다. PC 화면(`/ingest`) 등 다른 이동이 `/study` 저장본을 덮지 않게 한다.
    const isStudy = url.pathname === "/study" || url.pathname === "/study/";
    event.respondWith(fetch(request).then((response) => {
      if (isStudy && response.ok && !response.redirected) { const copy = response.clone(); void caches.open(CACHE).then((cache) => cache.put("/study", copy)); }
      return response;
    }).catch(() => caches.match("/study").then((cached) => cached ?? Response.error())));
    return;
  }
  // 빌드 파일(assets/*)은 이름에 해시가 있어 저장본을 먼저 쓴다.
  event.respondWith(caches.match(request).then((cached) => cached ?? fetch(request).then((response) => {
    if (response.ok) { const copy = response.clone(); void caches.open(CACHE).then((cache) => cache.put(request, copy)); }
    return response;
  })));
});
