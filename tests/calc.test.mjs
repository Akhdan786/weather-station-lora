// Tes perhitungan dasbor: node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const C = require('../js/calc.js');
const S = require('../js/sim.js');

const MIN = 60e3, HOUR = 3600e3, DAY = 86400e3;
// 22 Des 2026 00.00 WIB
const D0 = Date.parse('2026-12-22T00:00:00+07:00');
const row = (seq, t, extra = {}) => ({ seq, t, rcv: t + 2000, ...extra });

test('paket hilang dihitung dari lompatan seq', () => {
  const rows = [row(10, D0), row(11, D0 + 45e3), row(14, D0 + 180e3), row(15, D0 + 225e3)];
  const p = C.analyzePackets(rows);
  assert.equal(p.received, 4);
  assert.equal(p.lost, 2);              // 12 dan 13
  assert.equal(p.restarts.length, 0);
  assert.equal(p.gaps.length, 1);
  assert.equal(Math.round(p.lossPct * 100) / 100, 33.33);
});

test('seq turun = TX restart, tidak dihitung hilang', () => {
  const rows = [row(812, D0), row(813, D0 + 45e3), row(0, D0 + 200e3), row(1, D0 + 245e3), row(3, D0 + 290e3)];
  const p = C.analyzePackets(rows);
  assert.equal(p.restarts.length, 1);
  assert.equal(p.restarts[0].fromSeq, 813);
  assert.equal(p.restarts[0].toSeq, 0);
  assert.equal(p.lost, 1);              // hanya seq 2 setelah restart
});

test('seq sama tidak dihitung hilang maupun restart', () => {
  const p = C.analyzePackets([row(5, D0), row(5, D0 + 1000), row(6, D0 + 2000)]);
  assert.equal(p.lost, 0);
  assert.equal(p.restarts.length, 0);
});

test('hujan per jam: kenaikan rain_today_mm dan reset pukul 00.00', () => {
  const from = D0 - 2 * HOUR; // 21 Des 22.00
  const pts = [
    { t: D0 - 2 * HOUR, rain: 10.0 },          // titik pertama: baseline hari sebelumnya -> tidak dihitung
    { t: D0 - 90 * MIN, rain: 12.4 },           // +2,4 di jam 22
    { t: D0 - 30 * MIN, rain: 15.0 },           // +2,6 di jam 23
    { t: D0 + 5 * MIN, rain: 0.6 },             // hari baru: reset -> +0,6 di jam 00
    { t: D0 + 40 * MIN, rain: 1.0 },            // +0,4 di jam 00
    { t: D0 + 70 * MIN, rain: null },           // null dilewati
    { t: D0 + 80 * MIN, rain: 1.0 },            // +0 di jam 01
  ];
  const h = C.hourlyRain(pts, from, D0 + 2 * HOUR);
  const get = (t) => h.find((x) => x.t === t).mm;
  assert.equal(get(D0 - 2 * HOUR), 2.4);
  assert.equal(get(D0 - HOUR), 2.6);
  assert.equal(get(D0), 1.0);
  assert.equal(get(D0 + HOUR), 0);
  assert.ok(h.every((x) => x.mm === null || x.mm >= 0), 'tidak boleh negatif saat reset');
});

test('hujan per jam: nilai turun di hari yang sama (TX restart) tidak negatif', () => {
  const pts = [{ t: D0 + 10 * HOUR, rain: 5 }, { t: D0 + 10.5 * HOUR, rain: 6 }, { t: D0 + 11.2 * HOUR, rain: 0.4 }];
  const h = C.hourlyRain(pts, D0 + 10 * HOUR, D0 + 12 * HOUR);
  assert.equal(h[0].mm, 1);
  assert.equal(h[1].mm, 0.4);
});

test('hujan per jam: rentang "Hari ini" memakai baseline 0 pada 00.00', () => {
  const h = C.hourlyRain([{ t: D0 + 3 * MIN, rain: 0.4 }, { t: D0 + 50 * MIN, rain: 1.2 }], D0, D0 + HOUR);
  assert.equal(h[0].mm, 1.2);
});

test('summarize: rata-rata, hujan terakhir, hilang, restart, menyusul per interval', () => {
  const rows = [
    row(1, D0 + 10e3, { temp_bme: 26, rain_today_mm: 0.2 }),
    row(2, D0 + 60e3, { temp_bme: 28, rain_today_mm: 0.4 }),
    row(5, D0 + 6 * MIN, { temp_bme: null, rain_today_mm: 0.6 }),                  // 2 hilang
    { seq: 0, t: D0 + 7 * MIN, rcv: D0 + 20 * MIN, temp_bme: 27, rain_today_mm: null }, // restart + menyusul
  ];
  const b = C.summarize(rows, D0, D0 + HOUR, 300);
  assert.equal(b.length, 2);
  assert.deepEqual([b[0].n, b[0].temp_bme, b[0].rain_today_last, b[0].lost, b[0].restarts, b[0].late], [2, 27, 0.4, 0, 0, 0]);
  assert.deepEqual([b[1].n, b[1].temp_bme, b[1].rain_today_last, b[1].lost, b[1].restarts, b[1].late], [2, 27, 0.6, 2, 1, 1]);
  const tot = C.totals(b);
  assert.equal(tot.lost, 2);
  assert.equal(tot.restarts, 1);
});

test('fillBuckets mengisi interval kosong dengan null (garis terputus)', () => {
  const b = C.summarize([row(1, D0 + 1000, { temp_bme: 25 }), row(2, D0 + 20 * MIN, { temp_bme: 26 })], D0, D0 + 30 * MIN, 300);
  const f = C.fillBuckets(b, D0, D0 + 30 * MIN, 300);
  assert.equal(f.length, 6);
  assert.equal(f[1].temp_bme, undefined);  // ECharts memutus garis pada nilai kosong
  assert.equal(f[1].n, 0);
});

test('interval diperbesar agar ringkasan tidak melebihi 1000 baris', () => {
  assert.equal(C.effectiveBucket(D0, D0 + 7 * DAY, 300), 605);
  assert.equal(C.effectiveBucket(D0, D0 + 7 * DAY, 1800), 1800);
});

test('suhu/kelembapan memakai BME280, atau DHT22 jika BME280 null; selisih memakai sensor yang sama', () => {
  assert.deepEqual(C.pickTemp({ temp_bme: 28.4, temp_dht: 29 }), { v: 28.4, src: 'BME280' });
  assert.deepEqual(C.pickTemp({ temp_bme: null, temp_dht: 29 }), { v: 29, src: 'DHT22' });
  assert.deepEqual(C.pickHum({ hum_bme: null, hum_dht: null }), { v: null, src: null });
  const d = C.deltaSame({ temp_bme: null, temp_dht: 29.0 }, { temp_bme: 27, temp_dht: 28.4 }, C.pickTemp);
  assert.equal(Math.round(d * 10) / 10, 0.6);
});

test('format angka id-ID dan null', () => {
  assert.equal(C.fmt(28.4), '28,4');
  assert.equal(C.fmt(1009.7), '1.009,7');
  assert.equal(C.fmt(null), '-');
  assert.equal(C.fmt(undefined), '-');
  assert.equal(C.fmtDelta(0.64), '+0,6');
  assert.equal(C.fmtDelta(-1.25, 1), '\u22121,3');
  assert.equal(C.hhmm(Date.parse('2026-12-22T06:05:00Z')), '13.05');
});

test('data menyusul: received_at > 5 menit setelah measured_at', () => {
  assert.equal(C.isLate({ t: D0, rcv: D0 + 5 * MIN }), false);
  assert.equal(C.isLate({ t: D0, rcv: D0 + 5 * MIN + 1 }), true);
});

test('aktivitas: restart, data menyusul, koneksi pulih', () => {
  const rows = [];
  let seq = 100;
  for (let t = D0; t < D0 + HOUR; t += 45e3) {
    const late = t >= D0 + 20 * MIN && t < D0 + 30 * MIN;
    rows.push({ seq: seq++, t, rcv: late ? D0 + 31 * MIN + (t - D0) / 1000 : t + 2000 });
  }
  rows.push({ seq: 0, t: D0 + HOUR + 100e3, rcv: D0 + HOUR + 102e3 });
  const ev = C.activities(rows);
  const kinds = ev.map((e) => e.kind).sort();
  assert.deepEqual(kinds, ['late', 'reconnect', 'restart']);
});

test('peringatan: hujan lebat, packet loss > 5%, sensor gagal, data basi', () => {
  const rows = [];
  for (let i = 0; i < 20; i++) rows.push({ seq: i * (i < 10 ? 1 : 2), t: D0 + i * 45e3, rcv: D0 + i * 45e3, rain_rate_mmh: i === 5 ? 32 : 1, temp_bme: 26, hum_bme: 70, pressure_hpa: 1009, temp_dht: 26, hum_dht: 70, lux: 0 });
  const latest = { ...rows[19], temp_dht: null, hum_dht: null };
  const a = C.alerts({ rows, latest, lastRcv: rows[19].rcv, now: rows[19].rcv + 4 * MIN });
  const kinds = a.map((x) => x.kind).sort();
  assert.deepEqual(kinds, ['loss', 'rain', 'sensor', 'stale']);
  assert.match(a.find((x) => x.kind === 'stale').title, /^Tidak ada data masuk sejak \d\d\.\d\d$/);
  assert.match(a.find((x) => x.kind === 'sensor').title, /DHT22/);
});

test('CSV: pemisah titik koma, koma desimal, null kosong', () => {
  const csv = C.toCsv([{ node_id: 'TX01', seq: 7, t: D0, rcv: D0 + 1000, temp_bme: 28.4, hum_bme: null, lux: 120 }]);
  const lines = csv.replace('\uFEFF', '').trim().split('\r\n');
  assert.equal(lines[0].split(';').length, C.CSV_COLS.length);
  assert.equal(lines[1].split(';')[2], '2026-12-22 00:00:00');
  assert.equal(lines[1].split(';')[4], '28,4');
  assert.equal(lines[1].split(';')[5], '');
});

test('simulasi: 7 hari berisi hujan lebat, paket hilang, satu restart, data menyusul', () => {
  const now = Date.now();
  const sim = S.createSim({ nodeId: 'TX01', now });
  const rows = sim.rows;
  assert.ok(rows.length > 9000 && rows.length < 21000, 'jumlah paket 7 hari: ' + rows.length);
  assert.ok(rows[0].t >= now - 7 * DAY - MIN);
  const p = C.analyzePackets(rows);
  assert.equal(p.restarts.length, 1);
  assert.ok(p.lost > 20 && p.lossPct < 5, 'loss ' + p.lossPct);
  assert.ok(rows.filter(C.isLate).length > 30, 'ada data menyusul');
  assert.equal(C.heavyRainEpisodes(rows.filter((r) => r.t > now - DAY)).length, 1);
  assert.ok(rows.some((r) => r.lux === null) && rows.some((r) => r.temp_dht === null));
  // rain_today tidak pernah turun dalam satu hari
  for (let i = 1; i < rows.length; i++) {
    if (C.dayKey(rows[i].t) === C.dayKey(rows[i - 1].t)) assert.ok(rows[i].rain_today_mm >= rows[i - 1].rain_today_mm);
  }
  // paket live berikutnya
  const fresh = sim.advance(now + 2 * MIN);
  assert.ok(fresh.length >= 1);
});
