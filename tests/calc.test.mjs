// Tes perhitungan dasbor: node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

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

test('seq sama dengan waktu ukur berbeda = TX restart, tidak dihitung hilang', () => {
  const row = (seq, m) => ({ seq, t: D0 + m * MIN, rcv: D0 + m * MIN });
  const rows = [row(24, 0), row(25, 1), row(1, 16), row(1, 17), row(1, 19)];
  const p = C.analyzePackets(rows);
  assert.equal(p.lost, 0);
  assert.equal(p.restarts.length, 3);
  assert.deepEqual(C.activities(rows, D0 + 20 * MIN).filter((e) => e.kind === 'restart').map((e) => e.title), ['TX restart 3 kali']);
  const warn = (now) => C.alerts({ rows, latest: null, lastRcv: null, now }).filter((x) => x.kind === 'restart').map((x) => x.title);
  assert.deepEqual(warn(D0 + 20 * MIN), ['TX restart 3 kali dalam 1 jam']);
  assert.deepEqual(warn(D0 + 100 * MIN), []); // sudah lewat 1 jam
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

test('suhu memakai BMP280, atau DHT22 jika BMP280 null', () => {
  assert.deepEqual(C.pickTemp({ temp_bme: 28.4, temp_dht: 29 }), { v: 28.4, src: 'BMP280' });
  assert.deepEqual(C.pickTemp({ temp_bme: null, temp_dht: 29 }), { v: 29, src: 'DHT22' });
  assert.deepEqual(C.pickTemp({ temp_bme: null, temp_dht: null }), { v: null, src: null });
});

test('titik embun dan suhu terasa dihitung dari DHT22 bila TX tidak mengirimnya', () => {
  const r = { temp_bme: 30, temp_dht: 30.4, hum_dht: 70, dew_point: null, heat_index: null };
  assert.ok(Math.abs(C.pickDew(r) - C.dewPoint(30.4, 70)) < 1e-9);
  assert.ok(Math.abs(C.pickHeat(r) - C.heatIndex(30.4, 70)) < 1e-9);
  assert.equal(C.pickDew({ ...r, dew_point: 24 }), 24);
  assert.equal(C.pickDew({ ...r, hum_dht: null, hum_bme: 80 }), null);
  assert.equal(C.pickDew(null), null);
});

test('jendela grafik mengikuti data pertama dan merapatkan data yang masih pendek', () => {
  const now = D0 + 20 * HOUR, w = C.rangeWindow('24h', now);
  const mk = (from) => { const r = []; for (let t = from, s = 1; t <= now; t += 30e3) r.push({ seq: s++, t, rcv: t + 1000, temp_bme: 28 }); return r; };
  const short = mk(now - 50 * MIN), a = C.fitWindow(w, C.summarize(short, w.from, w.to, 300), short, '24h', now);
  assert.equal(a.viewFrom, now - 50 * MIN); // 19.10, kelipatan 10 menit
  assert.deepEqual([a.barStep, C.fitWindow(w, [], [], '24h', now).barStep, C.fitWindow(w, [], [], '7d', now).barStep], [10 * MIN, HOUR, DAY]);
  assert.equal(a.w.bucketSec, 120);
  assert.equal(a.buckets.reduce((s, b) => s + b.n, 0), short.length);
  const full = mk(w.from), b = C.fitWindow(w, C.summarize(full, w.from, w.to, 300), full, '24h', now);
  assert.equal(b.viewFrom, w.from);
  assert.equal(b.w.bucketSec, 300);
  assert.equal(C.fitWindow(w, [], [], '24h', now).viewFrom, w.from);
});

test('hujan per 10 menit: jumlahnya sama dengan per jam', () => {
  const pts = [0, 0, 0.5, 0.9, 0.9, 1.4].map((rain, i) => ({ t: D0 + i * 5 * MIN, rain }));
  const s = (x) => Math.round(x.reduce((a, h) => a + (h.mm || 0), 0) * 100) / 100;
  const ten = C.hourlyRain(pts, D0, D0 + HOUR, 10 * MIN);
  assert.deepEqual(ten.slice(0, 3).map((h) => h.mm), [0, 0.9, 0.5]);
  assert.equal(s(ten), s(C.hourlyRain(pts, D0, D0 + HOUR)));
});

test('hujan per hari: mengikuti hari WIB, jumlahnya sama dengan penghitung harian', () => {
  const w = C.rangeWindow('7d', D0 + 10 * HOUR);
  assert.equal(w.from, D0 - 6 * DAY);
  const pts = [[-30, 2], [-25, 5], [-1, 5], [1, 0.4], [9, 3]].map(([h, rain]) => ({ t: D0 + h * HOUR, rain }));
  const day = new Map(C.hourlyRain(pts, w.from, w.to, DAY).map((x) => [x.t, x.mm]));
  assert.deepEqual([day.get(D0 - 2 * DAY), day.get(D0 - DAY), day.get(D0)], [5, 5, 3]);
});

test('paket per interval: langsung, susulan, hilang, dan interval kosong', () => {
  const b = [{ t: D0 + 5 * MIN, n: 10, late: 2, lost: 1 }, { t: D0 + 50 * MIN, n: 4, late: 0, lost: 0 }, { t: D0 + 2.5 * HOUR, n: 3, late: 3, lost: 2 }];
  assert.deepEqual(C.packetBars(b, D0, D0 + 2.9 * HOUR, HOUR), [
    { t: D0, direct: 12, late: 2, lost: 1 }, { t: D0 + HOUR, direct: 0, late: 0, lost: 0 }, { t: D0 + 2 * HOUR, direct: 0, late: 3, lost: 2 }]);
  assert.deepEqual(C.packetBars(b, D0 - DAY, D0 + 3 * HOUR, DAY).map((x) => x.direct + x.late + x.lost), [0, 20]);
});

test('perubahan 1 jam: dibanding median sekitar 1 jam sebelumnya, null bila tidak ada', () => {
  const rows = [[-64, 20], [-60, 25], [-57, 21], [-30, 40], [0, 23.5]].map(([m, temp_bme]) => ({ t: D0 + m * MIN, temp_bme }));
  const pick = (r) => r.temp_bme;
  assert.equal(C.hourChange(rows, rows.at(-1), pick), 2.5);
  assert.equal(C.hourChange(rows.slice(3), rows.at(-1), pick), null);
  assert.equal(C.hourChange(rows, { t: D0, temp_bme: null }, pick), null);
  assert.equal(C.hourChange(rows, null, pick), null);
});

test('perubahan tekanan 3 jam: naik, turun, atau stabil', () => {
  const rows = [[-180, 1010], [-60, 1005], [0, 1008.8]].map(([m, pressure_hpa]) => ({ t: D0 + m * MIN, pressure_hpa }));
  const diff = C.hourChange(rows, rows.at(-1), (r) => r.pressure_hpa, 3 * HOUR);
  assert.equal(Math.round(diff * 10) / 10, -1.2);
  assert.deepEqual([diff, 0.5, 0.49, 0, -0.49, -0.5].map((v) => C.trendWord(v, C.STEADY_HPA)), ['Turun', 'Naik', 'Stabil', 'Stabil', 'Stabil', 'Turun']);
});

const LUX = { dark: 10, bright: 10000 };

test('status cahaya: batas 10 dan 10.000 lux', () => {
  const text = (lux) => { const s = C.lightStatus(lux, null, LUX); return s && C.LIGHT[s]; };
  assert.deepEqual([0, 9, 9.99, 10, 9999, 10000, 65535].map(text), ['Gelap', 'Gelap', 'Gelap', 'Redup', 'Redup', 'Terang', 'Terang']);
  assert.deepEqual([null, undefined, NaN].map(text), [null, null, null]);
});

test('status cahaya: baru turun setelah 10% di bawah batas', () => {
  const run = (...lux) => { let s = null; return lux.map((v) => (s = C.lightStatus(v, s, LUX))).join(' '); };
  assert.equal(run(9999, 10000, 9999, 9000, 8999, 9999, 10000), 'dim bright bright bright dim dim bright');
  assert.equal(run(9, 10, 9, 8.99, 9.99, 10), 'dark dim dim dark dark dim');
  assert.equal(run(20000, 9.5, 5), 'bright dim dark');   // turun jauh sekaligus
  assert.equal(run(5, 20000), 'dark bright');
});

test('status cahaya dari rangkaian paket: awal status, lux kosong, dan jeda data', () => {
  const now = (...list) => { const x = C.lightNow(list.map(([m, lux]) => ({ t: D0 + m * MIN, lux })), LUX); return [x.status, x.since === null ? null : (x.since - D0) / MIN]; };
  assert.deepEqual(now([0, 5], [1, 20], [2, 9.5], [3, 30]), ['dim', 1]);
  assert.deepEqual(now([0, 20000], [1, 21000]), ['bright', null]);                 // sejak awal data sudah terang
  assert.deepEqual(now([0, 5], [1, 20000], [2, null], [3, 9500]), ['bright', 1]);  // satu paket kosong tidak memutus
  assert.deepEqual(now([0, 5], [1, 20], [2, null], [3, null]), [null, 2]);
  assert.deepEqual(now([0, null], [1, null]), [null, null]);
  assert.deepEqual(now([0, 20000], [1, 20000], [30, 9500]), ['dim', null]);        // jeda 29 menit: batas tepat berlaku lagi
  assert.deepEqual(now(), [null, null]);
});

test('skala cahaya logaritmik: 0 lux di ujung kiri, tidak keluar dari skala', () => {
  assert.equal(C.luxPos(0), 0);
  assert.deepEqual([9, 99, 9999, 99999, 250000, -3].map((v) => Math.round(C.luxPos(v))), [20, 40, 80, 100, 100, 0]);
  for (let v = 0, p = -1; v < 1e5; v = v * 1.7 + 0.3) { assert.ok(C.luxPos(v) > p); p = C.luxPos(v); }
});

test('kondisi cuaca: data basi, hujan, lalu cahaya dan jam', () => {
  const name = (o, { stale = false, day = true } = {}) => {
    const r = { rain_rate_mmh: 0, lux: 500, ...o };
    return C.CONDITION[C.condition(r, { stale, day, light: C.lightStatus(r.lux, null, LUX) })];
  };
  assert.equal(C.condition(null, { stale: false, light: null, day: true }), 'none');
  assert.equal(name({ rain_rate_mmh: 50 }, { stale: true }), 'Tidak ada data');
  assert.deepEqual([0, 0.173, 20, 20.001, 21].map((rain_rate_mmh) => name({ rain_rate_mmh, lux: 20000 })), ['Cerah', 'Hujan', 'Hujan', 'Hujan lebat', 'Hujan lebat']);
  assert.equal(name({ rain_rate_mmh: 5, lux: null }), 'Hujan');      // hujan diperiksa sebelum cahaya
  assert.equal(name({ lux: null }), 'Cahaya tidak terbaca');
  assert.equal(name({ rain_rate_mmh: null }), 'Mendung');
  const lux = [9, 10, 9999, 10000];
  assert.deepEqual(lux.map((v) => name({ lux: v })), ['Gelap', 'Mendung', 'Mendung', 'Cerah']);
  assert.deepEqual(lux.map((v) => name({ lux: v }, { day: false })), ['Malam', 'Redup', 'Redup', 'Cerah']);
  assert.deepEqual(['06:59:59', '07:00:00', '16:59:59', '17:00:00', '00:00:00'].map((h) => C.isDay(Date.parse('2026-12-22T' + h + '+07:00'))), [false, true, true, false, false]);
});

test('awal hujan: paket pertama dengan intensitas di atas 0', () => {
  const since = (...x) => { const t = C.rainSince(x.map(([m, rain_rate_mmh]) => ({ t: D0 + m * MIN, rain_rate_mmh }))); return t === null ? null : (t - D0) / MIN; };
  assert.equal(since([0, 0], [1, 0.2], [2, null], [3, 0.7]), 1);
  assert.equal(since([0, 0], [1, 0.2], [2, 0], [3, 0], [4, 0.2]), 4);    // hujan kedua
  assert.equal(since([0, 0], [1, 0.2], [2, 0]), null);                   // sudah berhenti
  assert.equal(since([0, 0], [1, 0.2], [50, 0.4]), 1);                   // jeda 49 menit
  assert.equal(since([0, 0], [1, 0.2], [70, 0.4]), null);                // jeda lebih dari 1 jam
  assert.equal(since([0, 0], [30, 0.4]), null);                          // mulai di tengah jeda data
  assert.equal(since([0, 0.4], [1, 0.4]), null);                         // sudah hujan sejak awal data
  assert.equal(since(), null);
});

test('pilihan ?suasana= pada simulasi menghasilkan kondisi yang diminta, kapan pun dibuka', () => {
  const want = { cerah: 'Cerah', mendung: 'Mendung', hujan: 'Hujan', 'hujan-lebat': 'Hujan lebat', malam: 'Malam', gelap: 'Gelap', kosong: 'Tidak ada data' };
  for (const clock of ['00:20', '05:30', '12:00', '19:45']) {
    const now = Date.parse('2026-12-22T' + clock + ':00+07:00');
    for (const [name, text] of Object.entries(want)) {
      const sim = S.createSim({ now }), rows = sim.rows;
      S.applyScene(sim, name, now);
      const look = (at) => {
        const last = rows.at(-1), rcv = Math.max(...rows.slice(-200).map((r) => r.rcv));
        return C.CONDITION[C.condition(last, { stale: at - rcv > C.STALE_MS, light: C.lightNow(rows, LUX).status, day: sim.day })];
      };
      assert.equal(look(now), text, name + ' ' + clock);
      if (name !== 'kosong') { assert.ok(sim.advance(now + 2 * MIN).length); assert.equal(look(now + 2 * MIN), text, name + ' paket berikutnya'); }
      if (name.startsWith('hujan')) {
        const start = C.rainSince(rows);
        assert.ok(start > now - 66 * MIN && start < now - 60 * MIN, 'awal hujan ' + C.hhmm(start));
        for (let i = 1; i < rows.length; i++) if (C.dayKey(rows[i].t) === C.dayKey(rows[i - 1].t)) assert.ok(rows[i].rain_today_mm >= rows[i - 1].rain_today_mm);
      }
    }
  }
  const sim = S.createSim({ now: D0 }), before = JSON.stringify(sim.rows.slice(-50));
  for (const name of [null, '', 'badai', 'constructor']) S.applyScene(sim, name, D0);
  assert.equal(JSON.stringify(sim.rows.slice(-50)), before);             // nama lain diabaikan
});

test('jarum suhu berhenti di ujung skala', () => {
  const pos = (v) => C.gaugePct(v, { lo: 15, hi: 45 });
  assert.deepEqual([15, 30, 45, 52.4, -2].map(pos), [0, 50, 100, 100, 0]);
});

test('hujan terakhir: paket yang menambah penghitung, juga setelah reset', () => {
  const last = (...x) => { const t = C.lastRain(x.map(([h, rain_today_mm]) => ({ t: D0 + h * HOUR, rain_today_mm }))); return t === null ? null : (t - D0) / HOUR; };
  assert.equal(last([1, 0], [2, 0.5], [3, 0.5], [4, null], [5, 0.5]), 2);
  assert.equal(last([-2, 3], [-1, 3], [1, 0], [2, 0]), null);     // hanya reset 00.00
  assert.equal(last([-2, 3], [1, 0.2], [2, 0.2]), 1);             // hujan setelah 00.00
  assert.equal(last([1, 3], [2, 0], [3, 0]), null);               // penghitung direset di TX
  assert.equal(last([1, 3], [2, 0], [3, 0.2]), 3);
  assert.equal(last([1, 3]), null);                               // tidak ada pembanding
  assert.equal(last(), null);
});

test('ikon: satu untuk tiap kondisi, dan satu selama data dimuat', () => {
  const window = {};
  vm.runInNewContext(readFileSync(new URL('../js/sky.js', import.meta.url), 'utf8'), { window });
  assert.deepEqual(Object.keys(window.WSSky.ICON).sort(), [...Object.keys(C.CONDITION), 'load'].sort());
});

test('paket terakhir: hilang dari lompatan seq, restart tidak dihitung hilang', () => {
  const list = (count, ...seq) => C.lastPackets(seq.map((s, i) => row(s, D0 + i * MIN)), count).map(Number).join('');
  assert.equal(list(9, 1, 2, 5, 6), '110011');
  assert.equal(list(3, 1, 2, 5, 6), '011');
  assert.equal(list(9, 812, 813, 0, 1, 3), '111101');
  assert.equal(list(9), '');
  const now = Date.now(), rows = S.createSim({ now }).rows.filter((r) => r.t > now - DAY);
  const all = C.lastPackets(rows, Infinity), p = C.analyzePackets(rows);
  assert.deepEqual([all.filter((x) => x).length, all.filter((x) => !x).length], [p.received, p.lost]);
});

test('kejadian: data mulai masuk setelah lama kosong', () => {
  const now = D0 + 20 * HOUR, rows = [{ seq: 7, t: now - 10 * MIN, rcv: now - 10 * MIN }];
  assert.deepEqual(C.activities(rows, now).map((e) => e.kind), ['start']);
  assert.deepEqual(C.activities([{ seq: 1, t: now - DAY + MIN, rcv: now - DAY + MIN }], now), []);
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
  for (let i = 0; i < 20; i++) rows.push({ seq: i * (i < 10 ? 1 : 2), t: D0 + i * 45e3, rcv: D0 + i * 45e3, rain_rate_mmh: i === 5 || i >= 18 ? 32 : 1, temp_bme: 26, hum_bme: null, pressure_hpa: 1009, temp_dht: 26, hum_dht: 70, lux: 0 });
  const latest = { ...rows[19], temp_dht: null, hum_dht: null };
  const a = C.alerts({ rows, latest, lastRcv: rows[19].rcv, now: rows[19].rcv + 4 * MIN });
  const kinds = a.map((x) => x.kind).sort();
  assert.deepEqual(kinds, ['loss', 'rain', 'sensor', 'stale']);
  assert.match(a.find((x) => x.kind === 'stale').title, /^Tidak ada data sejak \d\d\.\d\d$/);
  assert.match(a.find((x) => x.kind === 'sensor').title, /DHT22/);
  assert.match(a.find((x) => x.kind === 'sensor').detail, /suhu dan kelembapan/);
  // hujan lebat yang sudah lewat menjadi kejadian, bukan peringatan
  const dry = rows.map((r) => ({ ...r })); dry.slice(18).forEach((r) => { r.rain_rate_mmh = 1; });
  const now = dry[19].rcv;
  assert.ok(!C.alerts({ rows: dry, latest: dry[19], lastRcv: now, now }).some((x) => x.kind === 'rain'));
  assert.deepEqual(C.activities(dry, now).filter((x) => x.kind === 'rain').map((x) => x.title), ['Hujan lebat, puncak 32,0 mm/jam']);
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

test('sumbu y: data sempit tidak terpotong dan skalanya tidak terlalu rapat', () => {
  assert.deepEqual(C.axisRange(1008.2, 1008.3, 4, 2), { min: 1006, max: 1010, interval: 2 });
  assert.equal(C.axisRange(1000, 1009, 4, 2), null);
  for (let lo = 1000; lo < 1004; lo += 0.1) {
    for (let w = 0; w <= 4; w += 0.1) {
      const r = C.axisRange(lo, lo + w, 4, 2);
      if (r) assert.ok(r.min <= lo && r.max >= lo + w && r.max - r.min >= 4, lo + '..' + (lo + w));
    }
  }
  const top = C.axisRange(97, 99.9, 10, 5, 100);
  assert.deepEqual([top.min, top.max], [90, 100]);
});
