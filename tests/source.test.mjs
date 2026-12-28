// Tes salinan data di memori (SupabaseSource): hasilnya harus sama dengan membaca seluruh tabel.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const C = globalThis.WSCalc = require('../js/calc.js');
require('../js/source.js');
const { SupabaseSource } = globalThis.WSSource;

const { MIN, HOUR, DAY } = C;
const T0 = Date.parse('2026-12-28T12:00:00+07:00');
const iso = (t) => new Date(t).toISOString().replace('.000Z', '+00:00');

/** Tabel readings tiruan dengan antarmuka supabase-js yang dipakai source.js. */
function server() {
  const s = { table: [], nextId: 1, log: [], fail: false, channels: [], removed: 0 };
  s.insert = (t, seq, o = {}) => {
    const r = { id: s.nextId++, node_id: 'TX01', seq, measured_at: iso(t), received_at: iso(o.rcv ?? t + 2000), temp_bme: 25 + (seq % 40) / 10,
      hum_bme: null, pressure_hpa: 1009, temp_dht: 26, hum_dht: 70, lux: null, dew_point: 20, heat_index: 27, rain_rate_mmh: 0, rain_today_mm: (seq % 7) / 2, rssi: -80, snr: 9 };
    s.table.push(r);
    if (o.push !== false) for (const c of s.channels) if (c.live) c.onRow({ new: { ...r } });
    return r;
  };
  class Query {
    constructor(cols) { this.cols = cols; this.f = []; this.o = []; this.a = 0; this.b = Infinity; }
    val(r, k) { return k.endsWith('_at') ? Date.parse(r[k]) : r[k]; }
    arg(k, v) { return k.endsWith('_at') ? Date.parse(v) : v; }
    eq(k, v) { this.f.push((r) => r[k] === v); return this; }
    gt(k, v) { this.f.push((r) => this.val(r, k) > this.arg(k, v)); return this; }
    gte(k, v) { this.f.push((r) => this.val(r, k) >= this.arg(k, v)); return this; }
    lt(k, v) { this.f.push((r) => this.val(r, k) < this.arg(k, v)); return this; }
    order(k, { ascending }) { this.o.push([k, ascending ? 1 : -1]); return this; }
    limit(n) { this.b = this.a + n - 1; return this; }
    range(a, b) { this.a = a; this.b = b; return this; }
    then(ok, no) {
      return Promise.resolve().then(() => {
        if (s.fail) throw new TypeError('Failed to fetch');
        const d = s.table.filter((r) => this.f.every((f) => f(r)))
          .sort((x, y) => { for (const [k, dir] of this.o) { const d = (this.val(x, k) - this.val(y, k)) * dir; if (d) return d; } return 0; })
          .slice(this.a, Math.min(this.b + 1, this.a + 1000)).map((r) => ({ ...r }));
        s.log.push({ kind: 'baca', rows: d.length });
        return { data: d, error: null };
      }).then(ok, no);
    }
  }
  s.client = {
    from: () => ({ select: (c) => new Query(c) }),
    rpc: async (name, p) => {
      const rows = s.table.map(C.normalizeRow).sort((a, b) => a.t - b.t);
      const d = C.summarize(rows, Date.parse(p.p_from), Date.parse(p.p_to), p.p_bucket_seconds).map(({ t, ...b }) => ({ bucket: iso(t), ...b }));
      s.log.push({ kind: 'rpc', rows: d.length });
      return { data: d, error: null };
    },
    channel: (topic) => {
      const c = { topic, live: false, on(_, __, cb) { c.onRow = cb; return c; }, subscribe(cb) { c.status = (x) => { c.live = x === 'SUBSCRIBED'; cb(x); }; s.channels.push(c); return c; } };
      return c;
    },
    removeChannel: (c) => { s.removed++; s.channels = s.channels.filter((x) => x !== c); c.status('CLOSED'); },
  };
  return s;
}

function open(s) {
  globalThis.supabase = { createClient: () => s.client };
  const src = new SupabaseSource({ NODE_ID: 'TX01', SUPABASE_URL: 'https://x', SUPABASE_PUBLISHABLE_KEY: 'k' });
  const seen = [], conn = [];
  src.subscribe((r) => seen.push(r), (c) => conn.push(c));
  return { src, seen, conn };
}
const settle = async () => { for (let i = 0; i < 60; i++) await Promise.resolve(); };

/** Bacaan dashboard dari memori dibandingkan dengan hitungan langsung dari seluruh tabel. */
async function same(src, s, label) {
  const now = Date.now(), all = s.table.map(C.normalizeRow).sort((a, b) => a.t - b.t);
  const ids = (rows) => rows.map((r) => r.id);
  assert.equal((await src.latest())?.id, all.at(-1)?.id, label + ': data terbaru');
  assert.equal(await src.lastReceived(), all.length ? Math.max(...all.map((r) => r.rcv)) : null, label + ': waktu diterima');
  for (const range of ['today', '24h', '7d']) {
    const w = C.rangeWindow(range, now), inW = all.filter((r) => r.t >= w.from && r.t < w.to);
    const strip = (b) => b.map(({ bucket, ...x }) => x);
    assert.deepEqual(strip(await src.summary(w.from, w.to, w.bucketSec)), C.summarize(all, w.from, w.to, w.bucketSec), label + ': ringkasan ' + range);
    for (const offset of [0, 20, 2880]) {
      assert.deepEqual(ids(await src.page(w.from, w.to, { asc: false, offset, limit: 21 })), ids([...inW].reverse().slice(offset, offset + 21)), label + ': tabel ' + range + ' ' + offset);
    }
    assert.deepEqual(ids(await src.all(w.from, w.to, '*')), ids(inW), label + ': CSV ' + range);
  }
}

/** Isi tabel dari start sampai end tiap step (30 detik), dengan satu paket hilang tiap 97 paket. */
function fill(s, start, end, step = 30e3) {
  let seq = 0;
  for (let t = start; t <= end; t += step) { seq++; if (seq % 97) s.insert(t, seq, { push: false }); }
  return seq;
}
function clock(t) { mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'], now: t }); }

test('data awal, data realtime, dan pergantian hari sama dengan seluruh tabel', async (t) => {
  clock(T0); t.after(() => mock.timers.reset());
  const s = server();
  let seq = fill(s, T0 - 8 * DAY, T0);
  const { src, seen } = open(s);
  s.channels[0].status('SUBSCRIBED');
  await src.sync();
  await same(src, s, 'awal');

  s.log.length = 0;
  for (let i = 0; i < 9; i++) { mock.timers.tick(30e3); s.insert(Date.now(), ++seq); await src.sync(); await src.latest(); }
  assert.equal(s.log.length, 0, 'data realtime tidak menimbulkan permintaan ke server');
  assert.equal(seen.filter((x) => x === 'realtime').length, 9);
  await same(src, s, 'realtime');

  for (let i = 0; i < 26 * 120; i++) { mock.timers.tick(30e3); s.insert(Date.now(), ++seq); if (i % 10 === 0) await src.sync(); }
  await src.sync();
  await same(src, s, 'setelah 26 jam');
  assert.ok(src.rows.length < 25 * 120 + 30, 'memori dibatasi sekitar 25 jam');
});

test('baris yang tidak sampai lewat Realtime terambil saat pencocokan 5 menit', async (t) => {
  clock(T0); t.after(() => mock.timers.reset());
  const s = server();
  let seq = fill(s, T0 - 2 * HOUR, T0);
  const { src } = open(s);
  s.channels[0].status('SUBSCRIBED');
  await src.sync();
  mock.timers.tick(30e3); s.insert(Date.now(), ++seq, { push: false }); // pesan hilang
  mock.timers.tick(30e3); s.insert(Date.now(), ++seq);                  // berikutnya sampai
  s.log.length = 0;
  mock.timers.tick(5 * MIN);
  await src.sync();
  assert.deepEqual(s.log, [{ kind: 'baca', rows: 2 }]);
  await same(src, s, 'pesan hilang');
});

test('data menyusul (baru dan lebih tua dari 24 jam) masuk ke tempatnya', async (t) => {
  clock(T0); t.after(() => mock.timers.reset());
  const s = server();
  let seq = fill(s, T0 - 6 * DAY, T0 - 30 * HOUR);
  s.insert(T0, seq + 3000, { push: false });
  const { src } = open(s);
  s.channels[0].status('SUBSCRIBED');
  await src.sync();
  await same(src, s, 'sebelum');
  mock.timers.tick(6 * MIN);
  for (let i = 1; i < 200; i++) s.insert(T0 - 30 * HOUR + i * 9 * MIN, seq + i, { rcv: Date.now() });
  await src.sync();
  await same(src, s, 'menyusul');
});

test('Realtime putus: baris baru diambil tiap 30 detik, dan error diteruskan', async (t) => {
  clock(T0); t.after(() => mock.timers.reset());
  const s = server();
  let seq = fill(s, T0 - HOUR, T0);
  const { src, seen, conn } = open(s);
  await src.sync();
  s.channels[0].status('CHANNEL_ERROR');
  assert.equal(conn.at(-1), 'polling');
  s.insert(T0 + 20e3, ++seq);
  mock.timers.tick(30e3); await settle();
  assert.equal(seen.at(-1), 'poll');
  await same(src, s, 'polling');
  const n = seen.length;
  mock.timers.tick(30e3); await settle();
  assert.equal(seen.length, n, 'tanpa data baru tidak ada pembaruan');

  s.fail = true;
  mock.timers.tick(30e3); await settle();
  assert.equal(seen.at(-1), 'poll-error');
  await assert.rejects(src.sync(), /Tidak dapat menghubungi server/);
  s.fail = false;
  s.insert(Date.now(), ++seq, { push: false });
  s.channels[0].status('SUBSCRIBED');
  assert.equal(conn.at(-1), 'realtime');
  await src.sync();
  await same(src, s, 'tersambung lagi');
});

test('tab tidak dilihat: tidak ada permintaan, dan data susul saat dibuka lagi', async (t) => {
  clock(T0); t.after(() => mock.timers.reset());
  const s = server();
  let seq = fill(s, T0 - 3 * HOUR, T0);
  const { src } = open(s);
  s.channels[0].status('SUBSCRIBED');
  await src.sync();
  for (const hours of [1, 40]) { // 40 jam: 24 jam terakhir dimuat ulang
    src.pause();
    assert.equal(s.channels.length, 0);
    s.log.length = 0;
    for (let i = 0; i < hours * 120; i++) { mock.timers.tick(30e3); s.insert(Date.now(), ++seq); }
    await settle();
    assert.equal(s.log.length, 0);
    src.resume();
    s.channels[0].status('SUBSCRIBED');
    await src.sync();
    await same(src, s, 'dibuka lagi setelah ' + hours + ' jam');
  }
});

test('tabel kosong, lalu data pertama masuk', async (t) => {
  clock(T0); t.after(() => mock.timers.reset());
  const s = server();
  const { src } = open(s);
  s.channels[0].status('SUBSCRIBED');
  await src.sync();
  assert.equal(await src.latest(), null);
  assert.equal(await src.lastReceived(), null);
  mock.timers.tick(30e3);
  s.insert(Date.now(), 1);
  await same(src, s, 'data pertama');
});

test('Realtime putus sebentar: baris yang terlewat disusul begitu tersambung', async (t) => {
  clock(T0); t.after(() => mock.timers.reset());
  const s = server();
  let seq = fill(s, T0 - HOUR, T0);
  const { src } = open(s);
  s.channels[0].status('SUBSCRIBED');
  await src.sync();
  s.channels[0].status('CLOSED');
  mock.timers.tick(10e3);
  s.insert(Date.now(), ++seq);
  s.channels[0].status('SUBSCRIBED');
  await src.sync();
  await same(src, s, 'putus sebentar');
});

test('pesan Realtime yang tiba saat 24 jam sedang dimuat langsung tampil', async (t) => {
  clock(T0); t.after(() => mock.timers.reset());
  const s = server();
  let seq = fill(s, T0 - 5 * HOUR, T0);
  const { src } = open(s);
  s.channels[0].status('SUBSCRIBED');
  const first = src.sync();
  while (s.log.length < 3) await Promise.resolve(); // tabel sudah terbaca, hasilnya belum digabung
  const r = s.insert(T0 + 2000, ++seq);
  await first;
  assert.equal((await src.latest()).id, r.id);
});

test('baris yang masuk selama pemuatan pertama tidak hilang', async (t) => {
  clock(T0); t.after(() => mock.timers.reset());
  const s = server();
  let seq = fill(s, T0 - 5 * HOUR, T0);
  const { src } = open(s);
  const first = src.sync();
  await Promise.resolve();
  s.insert(T0 + 1000, ++seq, { push: false });
  s.channels[0].status('SUBSCRIBED');
  s.insert(T0 + 2000, ++seq);
  await first;
  await src.sync();
  await same(src, s, 'selama memuat');
});

test('interval 10 detik: 24 jam termuat lengkap walau lebih dari satu halaman', async (t) => {
  clock(T0); t.after(() => mock.timers.reset());
  const s = server();
  let seq = fill(s, T0 - 25 * HOUR, T0, 10e3);
  const { src } = open(s);
  s.channels[0].status('SUBSCRIBED');
  await src.sync();
  mock.timers.tick(10e3);
  s.insert(Date.now(), ++seq);
  await same(src, s, '10 detik');
});
