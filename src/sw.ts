import { clientsClaim } from 'workbox-core';
import { ExpirationPlugin } from 'workbox-expiration';
import { CacheableResponsePlugin } from 'workbox-cacheable-response';
import { cleanupOutdatedCaches, precacheAndRoute } from 'workbox-precaching';
import { registerRoute } from 'workbox-routing';
import { CacheFirst, NetworkFirst, StaleWhileRevalidate } from 'workbox-strategies';

interface SwWindowClient {
  url: string;
  focused: boolean;
  focus?: () => Promise<SwWindowClient>;
}

interface SwNotification {
  close: () => void;
}

interface SwPushEvent extends Event {
  data?: {
    json: () => unknown;
    text: () => string;
  };
  waitUntil: (promise: Promise<unknown>) => void;
}

interface SwNotificationClickEvent extends Event {
  notification: SwNotification;
  waitUntil: (promise: Promise<unknown>) => void;
}

interface SwMessageEvent extends Event {
  data?: {
    type?: string;
    payload?: { adhanMode?: 'adhan_notif' | 'adhan_off' };
  };
}

interface SwRegistration {
  showNotification: (title: string, options?: Record<string, unknown>) => Promise<void>;
  getNotifications: (filter?: { tag?: string; includeTriggered?: boolean }) => Promise<SwNotification[]>;
}

interface SwGlobalScope {
  __WB_MANIFEST: Array<{ url: string; revision: string | null } | string>;
  registration: SwRegistration;
  clients: {
    matchAll: (options: { type: string; includeUncontrolled?: boolean }) => Promise<SwWindowClient[]>;
    openWindow: (url: string) => Promise<SwWindowClient | null>;
  };
  skipWaiting: () => Promise<void>;
  addEventListener: (type: string, listener: (event: Event) => void) => void;
}

const sw = self as unknown as SwGlobalScope;

sw.skipWaiting();
clientsClaim();

cleanupOutdatedCaches();
precacheAndRoute((self as unknown as SwGlobalScope).__WB_MANIFEST);

// Cache Google Fonts stylesheets & webfonts
registerRoute(
  ({ url }) =>
    url.origin === 'https://fonts.googleapis.com' || url.origin === 'https://fonts.gstatic.com',
  new CacheFirst({
    cacheName: 'sakina-google-fonts-v1',
    plugins: [
      new CacheableResponsePlugin({ statuses: [0, 200] }),
      new ExpirationPlugin({ maxEntries: 30, maxAgeSeconds: 60 * 60 * 24 * 365 }),
    ],
  })
);

// Cache selected Adhan audio locally for in-app playback
registerRoute(
  ({ url }) =>
    url.origin === 'https://www.islamcan.com' && url.pathname.startsWith('/audio/adhan/'),
  new CacheFirst({
    cacheName: 'sakina-adhan-audio-v1',
    plugins: [
      new CacheableResponsePlugin({ statuses: [0, 200] }),
      new ExpirationPlugin({ maxEntries: 10, maxAgeSeconds: 60 * 60 * 24 * 365 }),
    ],
  })
);

// Cache countries, cities & geocoding offline
registerRoute(
  ({ url }) =>
    url.origin === 'https://countriesnow.space' ||
    url.origin === 'https://nominatim.openstreetmap.org' ||
    url.origin === 'https://geocoding-api.open-meteo.com',
  new StaleWhileRevalidate({
    cacheName: 'sakina-locations-v1',
    plugins: [
      new CacheableResponsePlugin({ statuses: [0, 200] }),
      new ExpirationPlugin({ maxEntries: 60, maxAgeSeconds: 60 * 60 * 24 * 30 }),
    ],
  })
);

// Cache Quran Surah list and visited Surahs offline
registerRoute(
  ({ url }) => url.origin === 'https://api.alquran.cloud',
  new NetworkFirst({
    cacheName: 'sakina-quran-v1',
    networkTimeoutSeconds: 4,
    plugins: [
      new CacheableResponsePlugin({ statuses: [0, 200] }),
      new ExpirationPlugin({ maxEntries: 130, maxAgeSeconds: 60 * 60 * 24 * 60 }),
    ],
  })
);

const IDB_NAME = 'sakina-offline-db';
const IDB_STORE = 'state';

function openOfflineDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet<T>(key: string): Promise<T | null> {
  try {
    const db = await openOfflineDb();
    return await new Promise<T | null>((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(key);
      req.onsuccess = () => resolve((req.result as T) ?? null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

async function idbSet(key: string, value: unknown): Promise<void> {
  try {
    const db = await openOfflineDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // ignore storage errors
  }
}

async function clearShownNotifications() {
  try {
    const existing = await sw.registration.getNotifications();
    for (const n of existing) {
      n.close();
    }
  } catch {
    // ignore
  }
}

sw.addEventListener('message', (event: Event) => {
  const msgEvent = event as SwMessageEvent;
  if (msgEvent.data?.type === 'SKIP_WAITING') {
    sw.skipWaiting();
    return;
  }
  if (msgEvent.data?.type === 'CANCEL_ALL_NOTIFICATIONS') {
    void idbSet('notificationConfig', { adhanMode: 'adhan_off' });
    void clearShownNotifications();
    return;
  }
  if (msgEvent.data?.type === 'SYNC_NOTIF_MODE' && msgEvent.data.payload) {
    void idbSet('notificationConfig', msgEvent.data.payload);
  }
});

// Outside-the-app Web Push prayer notification (notification only, no background Adhan audio)
sw.addEventListener('push', (event: Event) => {
  const pushEvent = event as SwPushEvent;
  let data: {
    title?: string;
    body?: string;
    tag?: string;
  } = {};

  try {
    if (pushEvent.data) {
      data = pushEvent.data.json() as typeof data;
    }
  } catch {
    data = {
      title: 'السكينة AI',
      body: pushEvent.data?.text() || 'حان الآن وقت الصلاة',
    };
  }

  pushEvent.waitUntil(
    (async () => {
      const config = await idbGet<{ adhanMode?: string }>('notificationConfig');
      if (config?.adhanMode === 'adhan_off') {
        return;
      }
      await sw.registration.showNotification(data.title || 'السكينة AI', {
        body: data.body || 'حان الآن وقت الصلاة',
        icon: '/pwa-192x192.png',
        badge: '/pwa-192x192.png',
        tag: data.tag || `sakina-push-${Date.now()}`,
        renotify: true,
        data: { url: '/' },
      });
    })()
  );
});

// Tapping notification simply opens/focuses the app without triggering background audio
sw.addEventListener('notificationclick', (event: Event) => {
  const clickEvent = event as SwNotificationClickEvent;
  clickEvent.notification.close();

  clickEvent.waitUntil(
    sw.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then(async (windowClients) => {
        for (const client of windowClients) {
          if (client.focus) {
            await client.focus();
            return;
          }
        }
        await sw.clients.openWindow('/');
      })
  );
});
