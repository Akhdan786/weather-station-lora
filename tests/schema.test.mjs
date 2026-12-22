// Tes supabase/schema.sql pada Postgres (PGlite/WASM) dengan peran ala Supabase.
// Butuh: npm install (di folder tests/) -> @electric-sql/pglite
// Jalankan: node --test tests/schema.test.mjs
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { PGlite } = await import("@electric-sql/pglite");
const C = require('../js/calc.js');

const sql = fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8');
const db = new PGlite();

before(async () => {
  // Meniru lingkungan Supabase: peran API dan publikasi realtime.
  await db.exec(`
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;
    create publication supabase_realtime;
  `);
});

const asRole = async (role, q, params) => {
  await db.exec('set role ' + role);
  try { return await db.query(q, params); } finally { await db.exec('reset role'); }
};
const fails = async (role, q, re) => {
  await assert.rejects(asRole(role, q), re);
};

test('schema.sql bisa dijalankan dua kali', async () => {
  await db.exec(sql);
  await db.exec(sql);
  const r = await db.query(`select count(*)::int n from pg_constraint where conrelid = 'public.readings'::regclass and conname = 'readings_node_measured_key'`);
  assert.equal(r.rows[0].n, 1);
  const pub = await db.query(`select count(*)::int n from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'readings'`);
  assert.equal(pub.rows[0].n, 1);
  const rls = await db.query(`select relrowsecurity from pg_class where oid = 'public.readings'::regclass`);
  assert.equal(rls.rows[0].relrowsecurity, true);
});

test('service_role boleh INSERT dan SELECT; duplikat diabaikan dengan ON CONFLICT', async () => {
  await asRole('service_role', `insert into public.readings (node_id, seq, measured_at, temp_bme) values ('T0', 1, '2026-12-22T13:00:00+07:00', 28.4)`);
  const dup = await asRole('service_role', `insert into public.readings (node_id, seq, measured_at) values ('T0', 1, '2026-12-22T06:00:00Z') on conflict (node_id, measured_at) do nothing returning id`);
  assert.equal(dup.rows.length, 0);
  const r = await asRole('service_role', `select count(*)::int n from public.readings where node_id = 'T0'`);
  assert.equal(r.rows[0].n, 1);
  await fails('service_role', `delete from public.readings where node_id = 'T0'`, /permission denied/);
});

test('anon hanya boleh SELECT dan EXECUTE fungsi ringkasan', async () => {
  const r = await asRole('anon', `select node_id, temp_bme from public.readings where node_id = 'T0'`);
  assert.equal(r.rows[0].temp_bme, 28.4);
  await fails('anon', `insert into public.readings (node_id, seq, measured_at) values ('X', 1, now())`, /permission denied/);
  await fails('anon', `update public.readings set temp_bme = 0`, /permission denied/);
  await fails('anon', `delete from public.readings`, /permission denied/);
  const s = await asRole('anon', `select * from public.readings_summary('T0', '2026-12-22T00:00:00+07:00', '2026-12-23T00:00:00+07:00', 300)`);
  assert.equal(s.rows.length, 1);
  await fails('authenticated', `select * from public.readings_summary('T0', now() - interval '1 day', now(), 300)`, /permission denied/);
});

test('readings_summary sama dengan perhitungan JS (hilang, restart, menyusul, hujan terakhir, null)', async () => {
  const D0 = Date.parse('2026-12-21T22:00:00+07:00');
  const rows = [];
  let seq = 500, rain = 4.0;
  for (let i = 0; i < 400; i++) {
    const t = D0 + i * 45e3;
    if (i === 200) seq = 0;                       // TX restart
    const skip = i % 37 === 5;                    // paket hilang
    const late = i >= 300 && i < 330;             // data menyusul
    if (new Date(t + 7 * 3600e3).getUTCDate() !== new Date(t - 45e3 + 7 * 3600e3).getUTCDate()) rain = 0; // 00.00
    if (i % 9 === 0) rain = Math.round((rain + 0.2) * 10) / 10;
    if (!skip) {
      rows.push({
        node_id: 'P', seq, t, rcv: late ? D0 + 330 * 45e3 + i * 100 : t + 1500,
        temp_bme: i % 50 === 7 ? null : 25 + (i % 20) / 10, hum_dht: i % 13 === 0 ? null : 80 - (i % 7),
        rain_today_mm: i % 31 === 3 ? null : rain, rain_rate_mmh: i % 40,
        rssi: -90 - (i % 5), snr: 7.5,
      });
    }
    seq++;
  }
  for (const r of rows) {
    await asRole('service_role', `insert into public.readings (node_id, seq, measured_at, received_at, temp_bme, hum_dht, rain_today_mm, rain_rate_mmh, rssi, snr)
      values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [r.node_id, r.seq, new Date(r.t).toISOString(), new Date(r.rcv).toISOString(), r.temp_bme, r.hum_dht, r.rain_today_mm, r.rain_rate_mmh, r.rssi, r.snr]);
  }
  const from = D0, to = D0 + 6 * 3600e3;
  const q = await asRole('anon', `select * from public.readings_summary('P', $1, $2, 300)`, [new Date(from).toISOString(), new Date(to).toISOString()]);
  const js = C.summarize(rows, from, to, 300);
  assert.equal(q.rows.length, js.length);
  q.rows.forEach((s, i) => {
    const j = js[i];
    assert.equal(new Date(s.bucket).getTime(), j.t, 'bucket ' + i);
    for (const f of ['n', 'lost', 'restarts', 'late', 'rain_today_last', 'rain_rate_max']) assert.equal(s[f], j[f], f + ' bucket ' + i);
    for (const f of ['temp_bme', 'hum_dht', 'rssi', 'snr']) {
      if (j[f] === null) assert.equal(s[f], null);
      else assert.ok(Math.abs(s[f] - j[f]) < 0.011, f + ' bucket ' + i);
    }
  });
  const tot = C.totals(js);
  assert.equal(tot.restarts, 1);
  assert.ok(tot.lost > 5);
  assert.equal(tot.late, rows.filter(C.isLate).length);
  assert.ok(tot.late >= 20);
  // hujan per jam dari hasil SQL: reset 00.00 tidak menghasilkan nilai negatif
  const hours = C.hourlyRain(q.rows.map((s) => ({ t: new Date(s.bucket).getTime(), rain: s.rain_today_last })), from, to);
  assert.ok(hours.every((h) => h.mm === null || h.mm >= 0));
});

test('rentang 7 hari dengan interval kecil tetap <= 1000 baris', async () => {
  const q = await asRole('anon', `select count(*)::int n, min(extract(epoch from bucket)::bigint % 605) m
    from public.readings_summary('P', '2026-12-15T00:00:00Z', '2026-12-22T00:00:00Z', 60)`);
  assert.ok(q.rows[0].n <= 1000);
});
