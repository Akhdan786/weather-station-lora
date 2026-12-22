// =====================================================================
// Weather Station LoRa - Edge Function "ingest"
// Menerima data dari node RX dan menyimpannya ke tabel public.readings.
//
// Satu file utuh tanpa import (bisa ditempel langsung di Dashboard Supabase).
// Pengaturan fungsi: verify_jwt = false ("Enforce JWT verification" dimatikan).
// Autentikasi perangkat: header x-device-token == secret DEVICE_TOKEN.
// Secret key dibaca dari SUPABASE_SECRET_KEYS (format kunci baru, entri "default").
// Kontrak lengkap: docs/API.md
// =====================================================================

const MAX_BATCH = 50;
const MAX_BODY_BYTES = 64 * 1024;
const FUTURE_LIMIT_MS = 10 * 60 * 1000;
const MIN_YEAR = 2026;

// Rentang wajar per kolom. Di luar rentang -> kolom itu disimpan null + peringatan.
const FIELDS: Record<string, [number, number]> = {
  temp_bme: [-40, 85],
  hum_bme: [0, 100],
  pressure_hpa: [300, 1100],
  temp_dht: [-40, 80],
  hum_dht: [0, 100],
  lux: [0, 200000],
  dew_point: [-60, 60],
  heat_index: [-60, 100],
  rain_rate_mmh: [0, 500],
  rain_today_mm: [0, 2000],
  rssi: [-200, 20],
  snr: [-40, 40],
};

const ISO_ZONED = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;
const NODE_ID_RE = /^[A-Za-z0-9_-]{1,32}$/;

type Row = Record<string, string | number | null>;
type Rejected = { index: number; reason: string; node_id?: unknown; measured_at?: unknown };
type Warning = { index: number; field: string; reason: string };

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

/** Perbandingan string dengan waktu konstan (hindari timing attack pada token). */
function safeEqual(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a);
  const eb = new TextEncoder().encode(b);
  let diff = ea.length ^ eb.length;
  const n = Math.max(ea.length, eb.length);
  for (let i = 0; i < n; i++) diff |= (ea[i] ?? 0) ^ (eb[i] ?? 0);
  return diff === 0;
}

/** Parse measured_at ISO 8601 dengan zona waktu. Mengembalikan ms atau pesan error. */
function parseMeasuredAt(v: unknown): { ms: number; year: number } | string {
  if (typeof v !== 'string') return 'measured_at wajib berupa string ISO 8601 dengan zona, contoh 2026-12-22T13:05:30+07:00';
  const m = ISO_ZONED.exec(v);
  if (!m) return 'measured_at harus ISO 8601 lengkap dengan zona (Z atau +07:00), contoh 2026-12-22T13:05:30+07:00';
  const [, y, mo, d, h, mi, s, , zone] = m;
  const year = Number(y), month = Number(mo), day = Number(d), hour = Number(h), min = Number(mi), sec = Number(s);
  if (month < 1 || month > 12 || hour > 23 || min > 59 || sec > 59) return 'measured_at berisi tanggal/jam yang tidak valid';
  const dim = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day < 1 || day > dim) return 'measured_at berisi tanggal yang tidak ada';
  if (zone !== 'Z') {
    const zh = Number(zone.slice(1, 3)), zm = Number(zone.slice(4, 6));
    if (zh > 14 || zm > 59) return 'measured_at berisi zona waktu yang tidak valid';
  }
  const ms = Date.parse(v);
  if (!Number.isFinite(ms)) return 'measured_at tidak dapat dibaca';
  return { ms, year };
}

/** Validasi satu data. Mengembalikan baris siap simpan atau alasan penolakan. */
function validate(item: unknown, index: number, now: number, warnings: Warning[]): { row: Row; key: string } | string {
  if (item === null || typeof item !== 'object' || Array.isArray(item)) return 'data harus berupa objek JSON';
  const o = item as Record<string, unknown>;

  if (typeof o.node_id !== 'string' || !NODE_ID_RE.test(o.node_id)) {
    return 'node_id wajib, 1-32 karakter huruf/angka/_/-';
  }
  if (typeof o.seq !== 'number' || !Number.isInteger(o.seq) || o.seq < 0 || o.seq > 2147483647) {
    return 'seq wajib bilangan bulat 0..2147483647';
  }
  const t = parseMeasuredAt(o.measured_at);
  if (typeof t === 'string') return t;
  if (t.year < MIN_YEAR) return 'measured_at sebelum tahun ' + MIN_YEAR + ': RTC salah atau baterai RTC habis';
  if (t.ms > now + FUTURE_LIMIT_MS) return 'measured_at lebih dari 10 menit di masa depan: RTC salah';

  const row: Row = { node_id: o.node_id, seq: o.seq, measured_at: new Date(t.ms).toISOString() };
  for (const [f, [lo, hi]] of Object.entries(FIELDS)) {
    const v = o[f];
    if (v === undefined || v === null) { row[f] = null; continue; }
    if (typeof v !== 'number' || !Number.isFinite(v)) return f + ' harus angka atau null';
    if (v < lo || v > hi) {
      row[f] = null;
      warnings.push({ index, field: f, reason: f + ' = ' + v + ' di luar rentang ' + lo + '..' + hi + ', disimpan sebagai null' });
      continue;
    }
    row[f] = v;
  }
  return { row, key: o.node_id + '|' + t.ms };
}

class ServerError extends Error {}

/** Simpan baris lewat PostgREST. Duplikat (node_id, measured_at) diabaikan. */
async function insertRows(base: string, key: string, rows: Row[]): Promise<{ inserted: Row[] } | { clientError: string }> {
  let res: Response;
  try {
    res = await fetch(base + '/rest/v1/readings?on_conflict=node_id,measured_at&select=node_id,measured_at', {
      method: 'POST',
      headers: {
        apikey: key,
        'Content-Type': 'application/json',
        Prefer: 'resolution=ignore-duplicates,return=representation',
      },
      body: JSON.stringify(rows),
    });
  } catch (e) {
    throw new ServerError('database tidak dapat dihubungi: ' + (e as Error).message);
  }
  const text = await res.text();
  if (res.ok) {
    let data: unknown = [];
    try { data = text ? JSON.parse(text) : []; } catch { data = []; }
    return { inserted: Array.isArray(data) ? (data as Row[]) : [] };
  }
  // 401/403 = kunci/izin server salah; 5xx = gangguan server. Keduanya: RX harus mengirim ulang.
  if (res.status === 401 || res.status === 403 || res.status >= 500) {
    throw new ServerError('database menolak (' + res.status + '): ' + text.slice(0, 300));
  }
  return { clientError: text.slice(0, 300) };
}

export async function handler(req: Request): Promise<Response> {
  if (req.method !== 'POST') return json(405, { error: 'method_not_allowed', message: 'Gunakan POST' });

  // --- token perangkat ---
  const expected = (Deno.env.get('DEVICE_TOKEN') ?? '').trim();
  if (!expected) {
    // Secret belum diatur: tolak semua. 5xx agar RX menyimpan data dan mencoba lagi.
    return json(500, { error: 'server_misconfigured', message: 'Secret DEVICE_TOKEN belum diatur di server' });
  }
  const given = req.headers.get('x-device-token') ?? '';
  if (!safeEqual(given, expected)) return json(401, { error: 'unauthorized', message: 'x-device-token salah atau tidak ada' });

  // --- konfigurasi server ---
  const base = (Deno.env.get('SUPABASE_URL') ?? '').replace(/\/+$/, '');
  let secretKey = '';
  try {
    secretKey = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}')['default'] ?? '';
  } catch {
    secretKey = '';
  }
  if (!base || !secretKey) {
    return json(500, { error: 'server_misconfigured', message: 'SUPABASE_URL atau SUPABASE_SECRET_KEYS.default tidak tersedia' });
  }

  // --- body ---
  const len = Number(req.headers.get('content-length') ?? '0');
  if (len > MAX_BODY_BYTES) return json(413, { error: 'payload_too_large', message: 'Maksimal ' + MAX_BODY_BYTES + ' byte' });
  let text: string;
  try {
    text = await req.text();
  } catch {
    return json(400, { error: 'invalid_body', message: 'Body tidak dapat dibaca' });
  }
  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) {
    return json(413, { error: 'payload_too_large', message: 'Maksimal ' + MAX_BODY_BYTES + ' byte' });
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return json(400, { error: 'invalid_json', message: 'Body bukan JSON yang valid' });
  }
  const items: unknown[] = Array.isArray(body) ? body : [body];
  if (items.length === 0) return json(400, { error: 'empty_batch', message: 'Array kosong' });
  if (items.length > MAX_BATCH) {
    return json(413, { error: 'batch_too_large', message: 'Maksimal ' + MAX_BATCH + ' data per request; pecah kiriman' });
  }

  // --- validasi per data ---
  const now = Date.now();
  const rejected: Rejected[] = [];
  const warnings: Warning[] = [];
  const valid: { index: number; row: Row }[] = [];
  const seen = new Set<string>();
  let duplicates = 0;
  items.forEach((item, index) => {
    const r = validate(item, index, now, warnings);
    if (typeof r === 'string') {
      const o = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
      rejected.push({ index, reason: r, node_id: o.node_id, measured_at: o.measured_at });
      return;
    }
    if (seen.has(r.key)) { duplicates++; return; } // duplikat di dalam kiriman yang sama
    seen.add(r.key);
    valid.push({ index, row: r.row });
  });

  // --- simpan ---
  let accepted = 0;
  try {
    if (valid.length) {
      const res = await insertRows(base, secretKey, valid.map((v) => v.row));
      if ('inserted' in res) {
        accepted = res.inserted.length;
        duplicates += valid.length - res.inserted.length;
      } else {
        // Database menolak kiriman (mis. constraint). Simpan satu per satu agar
        // satu data rusak tidak menggagalkan yang lain.
        for (const v of valid) {
          const one = await insertRows(base, secretKey, [v.row]);
          if ('inserted' in one) {
            if (one.inserted.length) accepted++; else duplicates++;
          } else {
            rejected.push({ index: v.index, reason: 'ditolak database: ' + one.clientError, node_id: v.row.node_id, measured_at: v.row.measured_at });
          }
        }
      }
    }
  } catch (e) {
    console.error('ingest error', e);
    return json(503, { error: 'server_error', message: (e as Error).message, retry: true });
  }

  rejected.sort((a, b) => a.index - b.index);
  return json(200, {
    ok: true,
    received: items.length,
    accepted,
    duplicates,
    rejected: rejected.length,
    rejected_items: rejected,
    warnings,
  });
}

Deno.serve(handler);
