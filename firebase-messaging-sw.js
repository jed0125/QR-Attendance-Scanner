/* firebase-messaging-sw.js
 * Parent portal service worker (served from the site root).
 * - Firebase Cloud Messaging (compat SDK, same 13.1.0 version as the app pages)
 *   shows background push notifications and opens /parent.html on click.
 * - Caches only the static parent-portal app shell, network-first.
 *   Firestore, Auth, FCM, Apps Script, and any cross-origin or authenticated
 *   request are never cached.
 */

/* global firebase, importScripts */

const FIREBASE_SDK_VERSION = "13.1.0";
importScripts(`https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VERSION}/firebase-app-compat.js`);
importScripts(`https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VERSION}/firebase-messaging-compat.js`);

firebase.initializeApp({
  apiKey: "AIzaSyD7F1i9V_vB6Ek97BAFZJJWgZQ97UWJYco",
  authDomain: "gcnhs-attendance.firebaseapp.com",
  projectId: "gcnhs-attendance",
  storageBucket: "gcnhs-attendance.firebasestorage.app",
  messagingSenderId: "303274821756",
  appId: "1:303274821756:web:47880d140807aa929ca1f9"
});

const messaging = firebase.messaging();

const APP_SHELL_CACHE = "parent-portal-shell-v2";
const APP_SHELL_URLS = [
  "/parent.html",
  "/parent-login.html",
  "/manifest.json",
  "/css/styles.css",
  "/img/school-logo.png",
  "/img/icons/icon-192.png",
  "/img/icons/icon-512.png",
  "/img/icons/icon-maskable-192.png",
  "/img/icons/icon-maskable-512.png",
  "/js/firebase-config.js",
  "/js/site-config.js",
  "/js/parent.js",
  "/js/parent-profile.js",
  "/js/parent-login.js",
  "/js/device-alerts.js",
  "/js/school-calendar.js",
  "/js/alert-events.js",
  "/js/family-posts.js",
  "/js/auth-guard.js",
  "/js/nav.js",
  "/js/brand.js",
  "/js/escape.js",
  "/js/phone.js",
  "/js/csv.js"
];
const PARENT_PORTAL_URL = "/parent.html";
const DEFAULT_NOTIFICATION_ICON = "/img/icons/icon-192.png";

// --- App-shell caching (static files only, network-first) -------------------

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(APP_SHELL_CACHE)
      .then((cache) => Promise.allSettled(APP_SHELL_URLS.map((url) => (
        cache.add(new Request(url, { cache: "reload" }))
      ))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((key) => key.startsWith("parent-portal-shell-") && key !== APP_SHELL_CACHE)
          .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

/**
 * Only same-origin static app-shell GET requests are eligible for the cache.
 * Everything else (Firestore, Auth, FCM endpoints, Apps Script, non-GET,
 * cross-origin, requests with Authorization, Firebase Hosting reserved /__/
 * routes, query-string requests) is left untouched and never cached.
 */
function isCacheableAppShellRequest(request) {
  if (!request || request.method !== "GET") return false;
  if (request.headers.has("Authorization")) return false;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return false;
  if (url.pathname.startsWith("/__/")) return false;
  if (url.search) return false;
  if (url.pathname === "/firebase-messaging-sw.js") return false;

  if (request.mode === "navigate") return true;
  return /^\/(?:css|js|img|fonts)\//.test(url.pathname)
    || url.pathname === "/manifest.json";
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (!isCacheableAppShellRequest(request)) {
    // Not part of the static app shell: never intercept, never cache.
    return;
  }

  event.respondWith((async () => {
    try {
      const response = await fetch(request);
      if (response && response.ok && response.type === "basic" && !response.headers.has("Set-Cookie")) {
        const copy = response.clone();
        caches.open(APP_SHELL_CACHE)
          .then((cache) => cache.put(request, copy))
          .catch(() => {});
      }
      return response;
    } catch (error) {
      const cached = await caches.match(request, { ignoreSearch: true });
      if (cached) return cached;
      if (request.mode === "navigate") {
        const shell = await caches.match(PARENT_PORTAL_URL);
        if (shell) return shell;
      }
      throw error;
    }
  })());
});

// --- Background push notifications ------------------------------------------

function notificationContentFromPayload(payload) {
  const notification = (payload && payload.notification) || {};
  const data = (payload && payload.data) || {};
  const title = notification.title || data.title || "School attendance update";
  const body = notification.body || data.body || "Open the parent portal for details.";
  const icon = notification.icon || data.icon || DEFAULT_NOTIFICATION_ICON;
  const isPost = data.kind === "post";
  const url = isPost ? PARENT_PORTAL_URL + "#announcements" : PARENT_PORTAL_URL;
  return { title, body, icon, url, isPost };
}

messaging.onBackgroundMessage(async (payload) => {
  const { title, body, icon, url, isPost } = notificationContentFromPayload(payload);

  // If the push carried a `notification` block, the compat SDK auto-displays
  // its own copy (with a click handler that would open the site root). Close
  // those auto-displayed copies so only our notification remains and clicks
  // always open /parent.html.
  try {
    const existing = await self.registration.getNotifications();
    for (const item of existing) {
      if (item.data && item.data.FCM_MSG) item.close();
    }
  } catch (error) {
    // getNotifications is best-effort; showing our notification still works.
  }

  await self.registration.showNotification(title, {
    body,
    icon,
    badge: DEFAULT_NOTIFICATION_ICON,
    tag: isPost ? "parent-portal-post" : "parent-portal-attendance",
    data: { url }
  });
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const targetUrl = new URL(
    (event.notification.data && event.notification.data.url) || PARENT_PORTAL_URL,
    self.location.origin
  ).href;

  event.waitUntil((async () => {
    const windowClients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windowClients) {
      try {
        const clientUrl = new URL(client.url);
        if (clientUrl.origin === self.location.origin
          && clientUrl.pathname === new URL(targetUrl).pathname) {
          const targetHash = new URL(targetUrl).hash;
          if (targetHash && typeof client.navigate === "function") {
            const navigated = await client.navigate(targetUrl);
            if (navigated && "focus" in navigated) return navigated.focus();
          }
          if ("focus" in client) return client.focus();
        }
      } catch (error) {
        // Ignore malformed client URLs.
      }
    }
    if (self.clients.openWindow) {
      return self.clients.openWindow(targetUrl);
    }
    return undefined;
  })());
});
