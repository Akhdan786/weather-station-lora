// Tes Edge Function ingest di Node dengan PostgREST palsu: node --test tests/
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { setupFakeSupabase } from './fake-supabase.mjs';

const fake = setupFakeSupabase();
let handler;
before(async () => {
  const mod = await import('../supabase/functions/ingest/index.ts');
  handler = mod.handler;
  assert.equal(globalThis.__ingestHandler, handler, 'Deno.serve dipanggil dengan handler');
});
beforeEach(() => {
  fake.store.clear();
  fake.opts.mode = 'ok';
  fake.opts.rejectSeq = null;
  fake.envMap.DEVICE_TOKEN = 'token-uji-123';
});

const wib = (ms) => {
  const d = new Date(ms + 7 * 3600e3);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}T${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}+07:00`;
};
const now = Date.now();
const reading = (seq, ms = now - (100 - seq) * 45e3, extra = {}) => ({
  node_id: 'TEST', seq, measured_at: wib(ms),
  temp_bme: 28.4, hum_bme: 78.1, pressure_hpa: 1008.6, temp_dht: 28.9, hum_dht: 75.2, lux: 12034,
  dew_point: 24.3, heat_index: 32.9, rain_rate_mmh: 0, rain_today_mm: 3.2, rssi: -92, snr: 7.5, ...extra,
});
const post = (body, { token = 'token-uji-123', raw = false, method = 'POST' } = {}) => handler(new Request('http://x/functions/v1/ingest', {
  method,
  headers: { 'Content-Type': 'application/json', ...(token !== null ? { 'x-device-token': token } : {}) },
  body: method === 'GET' ? undefined : raw ? body : JSON.stringify(body),
}));
const read = async (res) => ({ status: res.status, body: await res.json() });

test('token salah atau tidak ada -> 401, tidak menyentuh database', async () => {
  const n = fake.calls.length;
  assert.equal((await post(reading(1), { token: 'salah' })).status, 401);
  assert.equal((await post(reading(1), { token: null })).status, 401);
  assert.equal(fake.calls.length, n);
});

test('secret DEVICE_TOKEN kosong -> semua request ditolak (5xx)', async () => {
  fake.envMap.DEVICE_TOKEN = '';
  const r = await read(await post(reading(1), { token: '' }));
  assert.equal(r.status, 500);
  assert.equal(r.body.error, 'server_misconfigured');
  assert.equal(fake.store.size, 0);
});

test('JSON rusak -> 400', async () => {
  const r = await read(await post('{"node_id":"TEST","seq":1,', { raw: true }));
  assert.equal(r.status, 400);
  assert.equal(r.body.error, 'invalid_json');
});

test('metode selain POST -> 405', async () => {
  assert.equal((await post(null, { method: 'GET' })).status, 405);
});

test('satu data diterima; secret key dikirim sebagai apikey', async () => {
  const r = await read(await post(reading(1)));
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.accepted, r.body.duplicates, r.body.rejected], [1, 0, 0]);
  const last = fake.calls[fake.calls.length - 1];
  assert.equal(last.headers.apikey, 'sb_secret_fake');
  assert.match(last.url, /on_conflict=node_id,measured_at/);
  assert.match(last.headers.Prefer, /resolution=ignore-duplicates/);
});

test('data duplikat (node_id, measured_at) diabaikan, termasuk dalam satu kiriman', async () => {
  await post(reading(1));
  const a = reading(1);
  const r = await read(await post([a, reading(2), { ...reading(2) }]));
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.accepted, r.body.duplicates, r.body.rejected], [1, 2, 0]);
  assert.equal(fake.store.size, 2);
});

test('zona waktu berbeda untuk instan yang sama dianggap duplikat', async () => {
  const ms = Date.parse('2026-12-22T13:05:30+07:00');
  await post(reading(1, ms));
  const r = await read(await post({ ...reading(1, ms), measured_at: '2026-12-22T06:05:30Z' }));
  assert.equal(r.body.duplicates, 1);
});

test('satu data rusak di tengah kiriman tidak menggagalkan yang lain', async () => {
  const batch = [reading(1), reading(2), { ...reading(3), temp_bme: 'panas' }, reading(4), { ...reading(5), measured_at: '2026-12-22 13:05:30' }, reading(6)];
  const r = await read(await post(batch));
  assert.equal(r.status, 200);
  assert.equal(r.body.received, 6);
  assert.equal(r.body.accepted, 4);
  assert.equal(r.body.rejected, 2);
  assert.deepEqual(r.body.rejected_items.map((x) => x.index), [2, 4]);
  assert.match(r.body.rejected_items[0].reason, /temp_bme/);
  assert.match(r.body.rejected_items[1].reason, /zona/);
});

test('aturan measured_at: wajib zona, >= 2026, maksimal 10 menit di masa depan, tanggal valid', async () => {
  const cases = [
    ['2026-12-22T13:05:30', /zona/],
    ['2025-12-31T23:59:59+07:00', /sebelum tahun 2026/],
    ['2000-01-01T00:00:00Z', /baterai RTC/],
    [wib(now + 11 * 60e3), /masa depan/],
    ['2026-02-30T10:00:00+07:00', /tidak ada/],
    ['2026-12-22T25:00:00+07:00', /tidak valid/],
    [1766383530, /string/],
  ];
  const r = await read(await post(cases.map(([m], i) => ({ ...reading(i + 1), measured_at: m }))));
  assert.equal(r.body.accepted, 0);
  assert.equal(r.body.rejected, cases.length);
  r.body.rejected_items.forEach((x, i) => assert.match(x.reason, cases[i][1], 'kasus ' + i));
  const ok = await read(await post({ ...reading(50), measured_at: wib(now + 9 * 60e3) }));
  assert.equal(ok.body.accepted, 1, '9 menit di depan masih diterima');
});

test('kolom sensor null/tidak ada disimpan null; di luar rentang -> null + warning', async () => {
  const item = reading(1, now - 60e3, { temp_dht: null, hum_dht: 6553.5 });
  delete item.lux;
  const r = await read(await post(item));
  assert.equal(r.body.accepted, 1);
  assert.equal(r.body.warnings.length, 1);
  assert.equal(r.body.warnings[0].field, 'hum_dht');
  const saved = [...fake.store.values()][0];
  assert.equal(saved.temp_dht, null);
  assert.equal(saved.hum_dht, null);
  assert.equal(saved.lux, null);
  assert.equal(saved.temp_bme, 28.4);
});

test('node_id/seq tidak valid ditolak', async () => {
  const r = await read(await post([{ ...reading(1), node_id: '' }, { ...reading(2), seq: -1 }, { ...reading(3), seq: 1.5 }, 'bukan objek', null]));
  assert.equal(r.body.rejected, 5);
  assert.equal(r.body.accepted, 0);
});

test('lebih dari 50 data -> 413; array kosong -> 400', async () => {
  const many = Array.from({ length: 51 }, (_, i) => reading(i));
  assert.equal((await post(many)).status, 413);
  assert.equal((await post([])).status, 400);
  const fifty = await read(await post(Array.from({ length: 50 }, (_, i) => reading(i))));
  assert.equal(fifty.body.accepted, 50);
});

test('database menolak satu baris -> kirim per baris, sisanya tetap masuk', async () => {
  fake.opts.rejectSeq = 3;
  const r = await read(await post([reading(1), reading(2), reading(3), reading(4)]));
  assert.equal(r.status, 200);
  assert.equal(r.body.accepted, 3);
  assert.equal(r.body.rejected, 1);
  assert.equal(r.body.rejected_items[0].index, 2);
  assert.match(r.body.rejected_items[0].reason, /ditolak database/);
});

test('gangguan server (database 500 / tidak terjangkau) -> 503 agar RX mengirim ulang', async () => {
  fake.opts.mode = 'fail500';
  assert.equal((await post(reading(1))).status, 503);
  fake.opts.mode = 'down';
  assert.equal((await post(reading(1))).status, 503);
  assert.equal(fake.store.size, 0);
  // kirim ulang setelah pulih -> masuk
  fake.opts.mode = 'ok';
  assert.equal((await read(await post(reading(1)))).body.accepted, 1);
});

test('SUPABASE_SECRET_KEYS tidak ada -> 500', async () => {
  const saved = fake.envMap.SUPABASE_SECRET_KEYS;
  fake.envMap.SUPABASE_SECRET_KEYS = undefined;
  assert.equal((await post(reading(1))).status, 500);
  fake.envMap.SUPABASE_SECRET_KEYS = 'bukan json';
  assert.equal((await post(reading(1))).status, 500);
  fake.envMap.SUPABASE_SECRET_KEYS = saved;
});
