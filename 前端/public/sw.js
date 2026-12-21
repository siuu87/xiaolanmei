/* 小蓝莓 Service Worker（R10）
 * 目标：慢网/弱网不再无限转圈或白屏，同时重复访问尽量吃缓存。
 *
 * 缓存分层（与后端 server.ts 的 Cache-Control 配合）：
 *  - /assets/*（Vite 带 hash 的 js/css/图片）：缓存优先，一次拉取后长期复用；
 *  - 页面导航（HTML）：网络优先（8s 超时）→ 成功则更新外壳 index.html；超时/失败回缓存外壳；
 *  - 其它同源静态文件（图标、manifest 等）：先回缓存、后台刷新（stale-while-revalidate）；
 *  - /api/*、非 GET、跨域、/sw.js、/version.json：完全不拦截（API 永不缓存）；
 *  - /dashboard*（Remember-Me 相册反代，非本 App SPA）：不拦截。
 * 升级缓存名即可让 activate 清掉旧缓存；v4 → v5：静态资源策略由「全部网络优先」改为分层。
 */
const CACHE = 'blueberry-shell-v5';
const SHELL = [
  '/',
  '/chat',
  '/index.html',
  '/manifest.webmanifest',
  '/icon.svg',
  '/icon-192.png',
  '/icon-512.png',
  '/apple-touch-icon.png',
];

/** 页面导航最多等 8s：超时先回缓存外壳（配合前端路由错误边界/懒加载兜底），不再无限白屏 */
const NAV_TIMEOUT_MS = 8_000;
/** 带 hash 的静态资源首次拉取最多等 12s；超时返回 504，让动态 import 失败进入错误边界 */
const ASSET_TIMEOUT_MS = 12_000;
/** 其余根目录静态文件（图标/manifest 等）网络刷新最多等 8s（有缓存时本就不阻塞） */
const STATIC_TIMEOUT_MS = 8_000;

/**
 * 带超时的 fetch：
 * - 普通请求（资源/接口）用 AbortController 真正取消底层请求；
 * - 导航请求（mode === 'navigate'）无法用 Request 构造器带 signal（浏览器限制），
 *   退化为 Promise.race 超时（底层请求被放弃但不阻塞返回）。
 */
function fetchWithTimeout(input, timeoutMs) {
  let controller = null;
  let target = input;
  try {
    controller = new AbortController();
    target = new Request(input, { signal: controller.signal });
  } catch {
    controller = null;
    target = input;
  }
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      if (controller) {
        try { controller.abort(); } catch { /* ignore */ }
      }
      reject(new Error('timeout'));
    }, timeoutMs);
  });
  return Promise.race([fetch(target), timeout]).finally(() => clearTimeout(timer));
}

function timeoutResponse(status, body, contentType) {
  return new Response(body, {
    status,
    statusText: status === 504 ? 'Gateway Timeout' : 'Service Unavailable',
    headers: { 'Content-Type': contentType, 'Cache-Control': 'no-store' },
  });
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      // 逐个 add：某个外壳地址失败（如临时 502）不至于整批都进不了缓存
      .then((cache) => Promise.allSettled(SHELL.map((url) => cache.add(url))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

/** /assets/*：缓存优先；未命中回源（带超时）并写入；离线/超时返回 504 交给错误边界 */
async function assetResponse(req) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(req);
  if (hit) return hit;
  try {
    const res = await fetchWithTimeout(req, ASSET_TIMEOUT_MS);
    const type = res.headers.get('content-type') || '';
    // 后端 SPA fallback 对不存在的 /assets/* 会回 index.html(200)：绝不能把 HTML 当成资源缓存，
    // 否则这个 hash 路径会被永久污染。按 504 交给动态 import 的错误边界。
    if (res.status === 200 && type.includes('text/html')) {
      return timeoutResponse(
        504,
        '/* 资源不存在或加载超时，请重试 */',
        'text/plain; charset=utf-8',
      );
    }
    if (res.status === 200) {
      await cache.put(req, res.clone()).catch(() => undefined);
    }
    return res;
  } catch {
    return timeoutResponse(
      504,
      '/* 资源加载超时或网络不可用，请重试 */',
      'text/plain; charset=utf-8',
    );
  }
}

/** 导航拿不到可用的 HTML 外壳（超时/断网/网关 5xx）且缓存里也没有外壳时的兜底页面 */
const OFFLINE_HTML =
  '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>木星</title><body style="font-family:system-ui;padding:24px;line-height:1.7"><p>当前网络不可用，应用外壳也还没有缓存成功。</p><p>请联网后重试。</p></body>';

/** 页面导航：网络优先（带超时）→ 成功更新外壳；超时/失败/非 200 回缓存外壳，无外壳则回离线页 */
async function navigationResponse(req) {
  const cache = await caches.open(CACHE);
  try {
    const res = await fetchWithTimeout(req, NAV_TIMEOUT_MS);
    const type = res.headers.get('content-type') || '';
    if (res.status === 200 && type.includes('text/html')) {
      // 用固定 key 存外壳，避免把其他 HTML（如 layout-studio.html）写进外壳缓存
      await cache.put('/index.html', res.clone()).catch(() => undefined);
      return res;
    }
    const hit = (await cache.match('/index.html')) || (await cache.match('/'));
    if (hit) return hit;
    // 没有缓存外壳时，不把网关 502/JSON 之类的原始错误页直接甩给用户
    return res.status === 200 ? res : timeoutResponse(503, OFFLINE_HTML, 'text/html; charset=utf-8');
  } catch {
    const hit = (await cache.match('/index.html')) || (await cache.match('/'));
    if (hit) return hit;
    return timeoutResponse(503, OFFLINE_HTML, 'text/html; charset=utf-8');
  }
}

/** 后台刷新同源静态文件：成功则写入缓存，失败/超时静默（有旧缓存就继续用旧的） */
async function refreshStatic(req) {
  try {
    const res = await fetchWithTimeout(req, STATIC_TIMEOUT_MS);
    if (res.status === 200) {
      const cache = await caches.open(CACHE);
      await cache.put(req, res.clone()).catch(() => undefined);
    }
    return res;
  } catch {
    return undefined;
  }
}

// 只接管同源静态 GET；API/流式接口/版本号/SW 自身一律放行，保持浏览器默认行为
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  let url;
  try {
    url = new URL(req.url);
  } catch {
    return;
  }
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;
  if (url.pathname === '/sw.js' || url.pathname === '/version.json') return;
  // Remember-Me 相册反代不是本 App 的静态页面，不能被写进外壳缓存
  if (url.pathname === '/dashboard' || url.pathname.startsWith('/dashboard/')) return;

  // 1) 哈希资源：缓存优先，未命中回源（带超时）
  if (url.pathname.startsWith('/assets/')) {
    const work = assetResponse(req);
    event.respondWith(work);
    // 保活到缓存写入完成，避免响应返回后 SW 被立刻回收导致缓存没落盘
    event.waitUntil(work.then(() => undefined).catch(() => undefined));
    return;
  }
  // 2) 页面导航：网络优先（带超时），失败/超时回缓存外壳
  if (req.mode === 'navigate' && !url.pathname.endsWith('.html')) {
    const work = navigationResponse(req);
    event.respondWith(work);
    event.waitUntil(work.then(() => undefined).catch(() => undefined));
    return;
  }
  // 3) 其余同源静态文件：有缓存立刻返回并后台刷新（不等待网络）；无缓存才等网络
  const refresh = refreshStatic(req);
  event.waitUntil(refresh.then(() => undefined));
  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const hit = await cache.match(req);
      if (hit) return hit;
      const res = await refresh;
      return res || timeoutResponse(504, '', 'text/plain; charset=utf-8');
    }),
  );
});

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : '' };
  }
  const title = data.title || '木星';
  const options = {
    body: data.body || '给你发了新消息',
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    tag: data.tag || 'blueberry',
    renotify: true,
    vibrate: [100, 50, 100],
    data: { url: data.url || '/chat' },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = event.notification.data?.url || '/chat';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const client of list) {
        if ('focus' in client) {
          client.focus();
          if ('navigate' in client) client.navigate(target).catch(() => undefined);
          return;
        }
      }
      return self.clients.openWindow(target);
    }),
  );
});
