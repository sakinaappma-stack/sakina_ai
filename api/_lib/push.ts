import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import type * as WebPushType from 'web-push';

const require = createRequire(import.meta.url);
const webpush = require('web-push') as typeof WebPushType;
import {
  CalculationMethod,
  CalculationParameters,
  Coordinates,
  Madhab,
  PrayerTimes,
} from 'adhan';

export type AdhanPrayerKey = 'fajr' | 'dhuhr' | 'asr' | 'maghrib' | 'isha';

export interface StoredPushDay {
  dateKey: string;
  fajrMs: number;
  dhuhrMs: number;
  asrMs: number;
  maghribMs: number;
  ishaMs: number;
}

export interface StoredPushRecord {
  endpoint: string;
  subscription: WebPushType.PushSubscription;
  cityName: string;
  cityLat?: number;
  cityLng?: number;
  calculationMethod?: string;
  madhab?: string;
  language: string;
  enabledPrayers: Record<AdhanPrayerKey, boolean>;
  schedule30Days: StoredPushDay[];
  firedKeys: string[];
  updatedAt: number;
}

const PRAYER_NAMES_AR: Record<AdhanPrayerKey, string> = {
  fajr: 'الفجر',
  dhuhr: 'الظهر',
  asr: 'العصر',
  maghrib: 'المغرب',
  isha: 'العشاء',
};

const PRAYER_NAMES_EN: Record<AdhanPrayerKey, string> = {
  fajr: 'Fajr',
  dhuhr: 'Dhuhr',
  asr: 'Asr',
  maghrib: 'Maghrib',
  isha: 'Isha',
};

const PRAYER_KEYS: AdhanPrayerKey[] = ['fajr', 'dhuhr', 'asr', 'maghrib', 'isha'];
const KV_SUBS_KEY = 'sakina:push:subs:v1';

const LOCAL_VAPID_FILE = path.resolve(process.cwd(), '.sakina-vapid.json');
const TMP_VAPID_FILE = '/tmp/sakina-vapid.json';
const LOCAL_SUBS_FILE = path.resolve(process.cwd(), '.sakina-push-subs.json');
const TMP_SUBS_FILE = '/tmp/sakina-push-subs.json';

let cachedVapid: { publicKey: string; privateKey: string; subject: string } | null = null;
const memorySubs = new Map<string, StoredPushRecord>();

function getKvConfig(): { url: string; token: string } | null {
  const url =
    process.env.KV_REST_API_URL?.trim() ||
    process.env.UPSTASH_REDIS_REST_URL?.trim() ||
    '';
  const token =
    process.env.KV_REST_API_TOKEN?.trim() ||
    process.env.UPSTASH_REDIS_REST_TOKEN?.trim() ||
    '';
  if (!url || !token) return null;
  return { url: url.replace(/\/+$/, ''), token };
}

export function getVapidConfig(): { publicKey: string; privateKey: string; subject: string } {
  const envPub = process.env.VAPID_PUBLIC_KEY?.trim() || '';
  const envPriv = process.env.VAPID_PRIVATE_KEY?.trim() || '';
  const subject = process.env.VAPID_SUBJECT?.trim() || 'mailto:sakina.app.ma@gmail.com';

  if (envPub && envPriv) {
    cachedVapid = { publicKey: envPub, privateKey: envPriv, subject };
    webpush.setVapidDetails(subject, envPub, envPriv);
    return cachedVapid;
  }

  if (cachedVapid) {
    return cachedVapid;
  }

  for (const filePath of [LOCAL_VAPID_FILE, TMP_VAPID_FILE]) {
    try {
      if (fs.existsSync(filePath)) {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as {
          publicKey?: string;
          privateKey?: string;
        };
        if (parsed.publicKey && parsed.privateKey) {
          cachedVapid = {
            publicKey: parsed.publicKey,
            privateKey: parsed.privateKey,
            subject,
          };
          webpush.setVapidDetails(subject, cachedVapid.publicKey, cachedVapid.privateKey);
          return cachedVapid;
        }
      }
    } catch {
      // try next path
    }
  }

  const generated = webpush.generateVAPIDKeys();
  cachedVapid = {
    publicKey: generated.publicKey,
    privateKey: generated.privateKey,
    subject,
  };
  for (const filePath of [LOCAL_VAPID_FILE, TMP_VAPID_FILE]) {
    try {
      fs.writeFileSync(filePath, JSON.stringify(generated));
      break;
    } catch {
      // read-only root fs on serverless; /tmp succeeds
    }
  }
  webpush.setVapidDetails(subject, cachedVapid.publicKey, cachedVapid.privateKey);
  return cachedVapid;
}

export async function loadAllPushSubscriptions(): Promise<Map<string, StoredPushRecord>> {
  const kv = getKvConfig();
  if (kv) {
    try {
      const res = await fetch(`${kv.url}/get/${encodeURIComponent(KV_SUBS_KEY)}`, {
        headers: { Authorization: `Bearer ${kv.token}` },
      });
      if (res.ok) {
        const json = (await res.json()) as { result?: string | null };
        if (json.result) {
          const arr = JSON.parse(json.result) as StoredPushRecord[];
          if (Array.isArray(arr)) {
            memorySubs.clear();
            for (const rec of arr) {
              if (rec?.endpoint && rec.subscription?.endpoint) {
                memorySubs.set(rec.endpoint, rec);
              }
            }
            return memorySubs;
          }
        }
      }
    } catch {
      // fall through to file/memory fallback
    }
  }

  for (const filePath of [LOCAL_SUBS_FILE, TMP_SUBS_FILE]) {
    try {
      if (fs.existsSync(filePath)) {
        const arr = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as StoredPushRecord[];
        if (Array.isArray(arr)) {
          for (const rec of arr) {
            if (rec?.endpoint && rec.subscription?.endpoint) {
              memorySubs.set(rec.endpoint, rec);
            }
          }
          break;
        }
      }
    } catch {
      // ignore malformed store
    }
  }

  return memorySubs;
}

export async function saveAllPushSubscriptions(map: Map<string, StoredPushRecord>): Promise<void> {
  const list = Array.from(map.values());
  const serialized = JSON.stringify(list);

  const kv = getKvConfig();
  if (kv) {
    try {
      await fetch(`${kv.url}/set/${encodeURIComponent(KV_SUBS_KEY)}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${kv.token}`,
          'Content-Type': 'application/json',
        },
        body: serialized,
      });
    } catch {
      // ignore KV write error
    }
  }

  for (const filePath of [LOCAL_SUBS_FILE, TMP_SUBS_FILE]) {
    try {
      fs.writeFileSync(filePath, serialized);
      break;
    } catch {
      // read-only root fs on serverless; /tmp succeeds
    }
  }
}

export function validatePushSubscribeBody(body: unknown): {
  ok: true;
  record: Omit<StoredPushRecord, 'firedKeys' | 'updatedAt'>;
} | {
  ok: false;
  error: string;
} {
  const raw = (body && typeof body === 'object' ? body : {}) as {
    subscription?: WebPushType.PushSubscription;
    cityName?: unknown;
    cityLat?: unknown;
    cityLng?: unknown;
    calculationMethod?: unknown;
    madhab?: unknown;
    language?: unknown;
    enabledPrayers?: Record<string, unknown>;
    schedule30Days?: unknown;
  };

  const endpoint = raw.subscription?.endpoint;
  if (typeof endpoint !== 'string' || !endpoint.startsWith('https://')) {
    return { ok: false, error: 'Valid HTTPS push subscription is required' };
  }

  const keys = raw.subscription?.keys;
  if (!keys || typeof keys.p256dh !== 'string' || typeof keys.auth !== 'string') {
    return { ok: false, error: 'Push subscription encryption keys are required' };
  }

  const ep = raw.enabledPrayers || {};
  const enabledPrayers: Record<AdhanPrayerKey, boolean> = {
    fajr: ep.fajr !== false,
    dhuhr: ep.dhuhr !== false,
    asr: ep.asr !== false,
    maghrib: ep.maghrib !== false,
    isha: ep.isha !== false,
  };

  const lat = Number(raw.cityLat);
  const lng = Number(raw.cityLng);

  return {
    ok: true,
    record: {
      endpoint,
      subscription: {
        endpoint,
        expirationTime: raw.subscription?.expirationTime ?? null,
        keys: {
          p256dh: keys.p256dh,
          auth: keys.auth,
        },
      },
      cityName: typeof raw.cityName === 'string' && raw.cityName.trim() ? raw.cityName.trim().slice(0, 120) : 'المغرب',
      cityLat: Number.isFinite(lat) ? lat : undefined,
      cityLng: Number.isFinite(lng) ? lng : undefined,
      calculationMethod:
        typeof raw.calculationMethod === 'string' ? raw.calculationMethod.slice(0, 40) : 'Morocco',
      madhab: raw.madhab === 'hanafi' ? 'hanafi' : 'shafi',
      language: typeof raw.language === 'string' ? raw.language.slice(0, 16) : 'ar',
      enabledPrayers,
      schedule30Days: Array.isArray(raw.schedule30Days)
        ? (raw.schedule30Days.slice(0, 35) as StoredPushDay[])
        : [],
    },
  };
}

function getAdhanCalcParams(methodId?: string, madhabId?: string): CalculationParameters {
  let params: CalculationParameters;
  switch (methodId) {
    case 'Morocco':
      params = CalculationMethod.MuslimWorldLeague();
      params.fajrAngle = 19;
      params.ishaAngle = 17;
      break;
    case 'UmmAlQura':
      params = CalculationMethod.UmmAlQura();
      break;
    case 'Egyptian':
      params = CalculationMethod.Egyptian();
      break;
    case 'Karachi':
      params = CalculationMethod.Karachi();
      break;
    case 'NorthAmerica':
      params = CalculationMethod.NorthAmerica();
      break;
    case 'Dubai':
      params = CalculationMethod.Dubai();
      break;
    case 'Kuwait':
      params = CalculationMethod.Kuwait();
      break;
    case 'Qatar':
      params = CalculationMethod.Qatar();
      break;
    case 'Turkey':
      params = CalculationMethod.Turkey();
      break;
    case 'Singapore':
      params = CalculationMethod.Singapore();
      break;
    default:
      params = CalculationMethod.MuslimWorldLeague();
      params.fajrAngle = 19;
      params.ishaAngle = 17;
      break;
  }
  params.madhab = madhabId === 'hanafi' ? Madhab.Hanafi : Madhab.Shafi;
  return params;
}

function getPrayerTimingsForNow(record: StoredPushRecord, nowMs: number): StoredPushDay[] {
  if (Array.isArray(record.schedule30Days) && record.schedule30Days.length > 0) {
    return record.schedule30Days;
  }

  if (typeof record.cityLat === 'number' && typeof record.cityLng === 'number') {
    const d = new Date(nowMs);
    const coords = new Coordinates(record.cityLat, record.cityLng);
    const params = getAdhanCalcParams(record.calculationMethod, record.madhab);
    const pt = new PrayerTimes(coords, d, params);
    const dateKey = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(
      d.getUTCDate()
    ).padStart(2, '0')}`;
    return [
      {
        dateKey,
        fajrMs: pt.fajr.getTime(),
        dhuhrMs: pt.dhuhr.getTime(),
        asrMs: pt.asr.getTime(),
        maghribMs: pt.maghrib.getTime(),
        ishaMs: pt.isha.getTime(),
      },
    ];
  }

  return [];
}

export async function dispatchDuePrayerPushes(): Promise<{
  checked: number;
  sent: number;
  removed: number;
}> {
  getVapidConfig();
  const map = await loadAllPushSubscriptions();
  if (map.size === 0) {
    return { checked: 0, sent: 0, removed: 0 };
  }

  const nowMs = Date.now();
  let dirty = false;
  let sent = 0;
  let removed = 0;
  const sendPromises: Array<Promise<void>> = [];

  for (const [endpoint, record] of map.entries()) {
    const days = getPrayerTimingsForNow(record, nowMs);
    for (const day of days) {
      for (const pKey of PRAYER_KEYS) {
        if (!record.enabledPrayers?.[pKey]) continue;
        const targetMs = day[`${pKey}Ms`];
        if (!Number.isFinite(targetMs) || targetMs <= 0) continue;

        const notifTag = `adhan-${day.dateKey}-${pKey}`;
        const diffMs = nowMs - targetMs;
        // 90-second window ensures a 1-minute Vercel Cron cycle hits every prayer once reliably
        if (diffMs >= -20000 && diffMs <= 90000 && !record.firedKeys.includes(notifTag)) {
          record.firedKeys.push(notifTag);
          if (record.firedKeys.length > 200) {
            record.firedKeys = record.firedKeys.slice(-120);
          }
          dirty = true;

          const isArabic = record.language === 'ar' || record.language === 'ur';
          const pName = isArabic ? PRAYER_NAMES_AR[pKey] : PRAYER_NAMES_EN[pKey];
          const body = isArabic
            ? `حان الآن وقت صلاة ${pName} - ${record.cityName}`
            : `Time for ${pName} prayer - ${record.cityName}`;

          const payload = JSON.stringify({
            title: 'السكينة AI',
            body,
            prayerKey: pKey,
            cityName: record.cityName,
            alertType: 'notif-only',
            url: '/',
            tag: notifTag,
          });

          sendPromises.push(
            webpush
              .sendNotification(record.subscription, payload)
              .then(() => {
                sent++;
              })
              .catch((err: { statusCode?: number }) => {
                if (err && (err.statusCode === 404 || err.statusCode === 410)) {
                  map.delete(endpoint);
                  removed++;
                  dirty = true;
                }
              })
          );
        }
      }
    }
  }

  await Promise.all(sendPromises);
  if (dirty) {
    await saveAllPushSubscriptions(map);
  }

  return { checked: map.size, sent, removed };
}
