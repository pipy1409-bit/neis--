/* 학교업무 길잡이 서비스 워커 — 앱 껍데기(정적 파일)와 자주 묻는 즉답을 오프라인에서도 연다.
 *
 *  · 배포마다 SW_BUILD 를 올린다. 캐시 이름이 바뀌면 activate 에서 옛 캐시를 지운다.
 *  · 새 서비스 워커는 설치되면 바로 대기열을 건너뛰고(skipWaiting) 화면을 넘겨받는다(clients.claim).
 *    화면(guide.html)은 새 서비스 워커가 넘겨받았을 때 딱 한 번만 새로 고침한다.
 *  · AI 엔드포인트(/api/ask-stream·/api/gemini·/api/vision·/api/ai)는 절대 캐시하지 않는다.
 *    무료 즉답(/api/instant)만 잠깐 캐시해 두었다가, 인터넷이 끊기면 그 사본을 보여 준다.
 */
const SW_BUILD = '2026-12-25-acc14';
const SHELL_CACHE = 'sg-shell-' + SW_BUILD;
const INSTANT_CACHE = 'sg-instant-' + SW_BUILD;
const INSTANT_MAX = 120;

const SCOPE = self.registration.scope;
const abs = (p) => new URL(p, SCOPE).href;
const SHELL = [abs(''), abs('index.html'), abs('manifest.json'), abs('icon-192.png'), abs('icon-512.png'), abs('icon-maskable-512.png'), abs('apple-touch-icon.png'), abs('favicon.svg')];
const INSTANT_PATH = new URL('api/instant', SCOPE).pathname;
const OFF_LINE = abs('index.html');

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      /* 한 파일이 없어도 설치를 막지 않는다(부분 실패는 다음 방문에 채운다) */
      await Promise.all(
        SHELL.map((url) =>
          cache.add(new Request(url, { cache: 'reload' })).catch(() => {})
        )
      );
      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keep = new Set([SHELL_CACHE, INSTANT_CACHE]);
      const names = await caches.keys();
      await Promise.all(names.filter((n) => !keep.has(n) && n !== 'sg-kb' /* 내려받은 업무 자료는 남긴다 */).map((n) => caches.delete(n)));
      await self.clients.claim();
    })()
  );
});

self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'SKIP_WAITING') self.skipWaiting();
});

async function trimInstant(cache) {
  try {
    const keys = await cache.keys();
    if (keys.length <= INSTANT_MAX) return;
    for (const k of keys.slice(0, keys.length - INSTANT_MAX)) await cache.delete(k);
  } catch (e) {}
}

/* 네트워크 먼저(빠르면 그대로), 실패하면 캐시한 껍데기 — 오프라인에서도 화면이 뜬다 */
async function navigationResponse(request) {
  const cache = await caches.open(SHELL_CACHE);
  try {
    const fresh = await fetch(request);
    if (fresh && fresh.ok) {
      try { await cache.put(request, fresh.clone()); } catch (e) {}
      try { await cache.put(OFF_LINE, fresh.clone()); } catch (e) {}
    }
    return fresh;
  } catch (e) {
    return (
      (await cache.match(request)) ||
      (await cache.match(OFF_LINE)) ||
      (await cache.match(abs(''))) ||
      new Response('<h1>오프라인</h1><p>인터넷에 연결되면 학교업무 길잡이가 열려요.</p>', {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      })
    );
  }
}

/* 정적 파일: 캐시를 먼저 주고, 뒤에서 새 사본으로 바꾼다 */
async function staleWhileRevalidate(request) {
  const cache = await caches.open(SHELL_CACHE);
  const hit = await cache.match(request);
  const net = fetch(request)
    .then((res) => {
      if (res && res.ok) cache.put(request, res.clone()).catch(() => {});
      return res;
    })
    .catch(() => null);
  return hit || (await net) || new Response('', { status: 504 });
}

/* 즉답 캐시: 온라인이면 새 답을 받아 두고, 끊기면 마지막 사본을 준다 */
async function instantResponse(request) {
  const cache = await caches.open(INSTANT_CACHE);
  try {
    const fresh = await fetch(request);
    if (fresh && fresh.ok) {
      cache.put(request, fresh.clone()).then(() => trimInstant(cache)).catch(() => {});
    }
    return fresh;
  } catch (e) {
    const hit = await cache.match(request);
    if (hit) return hit;
    return new Response(JSON.stringify({ ok: false, hit: false, offline: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
  }
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  let url;
  try { url = new URL(req.url); } catch (e) { return; }
  if (url.origin !== self.location.origin) return; /* jsDelivr·raw.githubusercontent 는 브라우저 캐시에 맡긴다 */

  if (url.pathname === INSTANT_PATH) {
    event.respondWith(instantResponse(req));
    return;
  }
  if (url.pathname.indexOf(new URL('api/', SCOPE).pathname) === 0) return; /* AI·검색 API 는 그대로 */

  if (url.pathname.includes('guide-kb-myeongji')) return; /* 학교 내부 자료는 기기에 남기지 않는다 */

  if (/guide-kb/.test(url.pathname)) return; /* 업무 자료(큰 파일)는 찾기 작업자가 따로 보관한다 — 여기서 또 받지 않는다 */

  if (req.mode === 'navigate') {
    event.respondWith(navigationResponse(req));
    return;
  }
  event.respondWith(staleWhileRevalidate(req));
});
