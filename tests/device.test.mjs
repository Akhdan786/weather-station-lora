// Tes status komponen TX/RX dan ringkasan hujan: node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const C = require('../js/calc.js');
const S = require('../js/sim.js');

const MIN = 60e3, HOUR = 3600e3, DAY = 86400e3;
const NOW = Date.parse('2026-12-26T14:00:00+07:00');
const pkt = (seq, t, extra = {}) => ({ seq, t, rcv: t + 2000, temp_bme: 28, hum_bme: null, pressure_hpa: 1008, temp_dht: 28.3,
  hum_dht: 74, lux: 30000, rain_rate_mmh: 0, rain_today_mm: 0, rssi: -88, snr: 7, ...extra });
const status = (rows, o = {}) => C.deviceStatus({ rows, latest: rows[rows.length - 1] || null,
  lastRcv: rows.length ? Math.max(...rows.map((r) => r.rcv)) : null, now: NOW, conn: 'realtime', error: null, ...o });
const part = (d, k) => d.parts.find((p) => p.key === k);

test('semua normal: TX dan RX aktif, SD card tetap tidak dipantau', () => {
  const s = status([pkt(1, NOW - 90e3), pkt(2, NOW - 45e3), pkt(3, NOW - 10e3)]);
  assert.equal(s.tx.state, 'ok');
  assert.equal(s.rx.state, 'ok');
  assert.ok(s.tx.parts.every((p) => p.state === 'ok'));
  assert.equal(part(s.rx, 'SD').state, 'na');
  assert.equal(part(s.rx, 'LORA').label, 'Sinyal kuat');
});

test('belum pernah ada paket: belum ada data, bukan normal', () => {
  const s = status([]);
  assert.equal(s.tx.state, 'wait');
  assert.equal(s.rx.state, 'wait');
  assert.ok(s.tx.parts.every((p) => p.state === 'wait'));
  assert.equal(part(s.rx, 'LORA').state, 'wait');
  assert.equal(part(s.server, 'DB').state, 'ok');
});

test('data basi: status lama tidak tampil sebagai normal', () => {
  const s = status([pkt(1, NOW - 10 * MIN)]);
  assert.equal(s.stale, true);
  assert.equal(s.tx.state, 'idle');
  assert.ok(![...s.tx.parts, ...s.rx.parts].some((p) => p.state === 'ok'));
  assert.match(part(s.tx, 'BMP280').detail, /Terakhir normal, 13\.50/);
  assert.equal(s.signal.bars, 0);
});

test('data basi dari hari lain menyebut tanggalnya', () => {
  const t = NOW - 3 * DAY, r = pkt(1, t);
  const s = C.deviceStatus({ rows: [], latest: r, lastRcv: r.rcv, now: NOW, conn: 'realtime', error: null });
  assert.match(part(s.tx, 'BMP280').detail, /23 Des, 14\.00/);
  assert.equal(part(s.tx, 'RTC').detail, 'Waktu ukur');
  const a = C.alerts({ rows: [], latest: r, lastRcv: r.rcv, now: NOW })[0];
  assert.match(a.title, /23 Des, 14\.00/);
  assert.match(a.detail, /^[23] hari\. Periksa TX, RX, dan Wi-Fi\.$/);
});

test('sensor gagal ditandai hanya pada komponennya', () => {
  const s = status([pkt(1, NOW - 60e3), pkt(2, NOW - 10e3, { lux: null })]);
  assert.equal(part(s.tx, 'BH1750').state, 'warn');
  assert.equal(part(s.tx, 'BMP280').state, 'ok');
  assert.equal(s.tx.label, '1 gangguan');
});

test('RTC: cepat, sesuai, dan jauh di belakang', () => {
  const at = (d) => C.clockStatus([1, 2, 3].map((i) => pkt(i, NOW - i * MIN, { rcv: NOW - i * MIN + d }))).state;
  assert.equal(at(-45e3), 'fast');
  assert.equal(at(3e3), 'ok');
  assert.equal(at(12 * MIN), 'behind');
  // satu data menyusul tidak membuat jam dianggap lambat
  assert.equal(C.clockStatus([pkt(1, NOW - HOUR, { rcv: NOW }), pkt(2, NOW - 5e3)]).state, 'ok');
});

test('sinyal LoRa: RSSI bagus tetapi SNR buruk tetap lemah', () => {
  assert.equal(C.signalLevel(-60, 9).bars, 4);
  assert.equal(C.signalLevel(-60, -14).bars, 1);
  assert.equal(C.signalLevel(-112, 2).text, 'Lemah');
  assert.equal(C.signalLevel(null, 5).bars, 0);
});

test('jejak 24 jam: total paket dan gagal sama dengan baris sumber', () => {
  const sim = S.createSim({ now: NOW, seed: 7 });
  const rows = sim.rows.filter((r) => r.t >= NOW - DAY);
  const h = C.hourlyHealth(rows, NOW);
  assert.equal(h.length, 24);
  assert.equal(h.reduce((s, b) => s + b.n, 0), rows.length);
  assert.equal(h.reduce((s, b) => s + b.fail.BH1750, 0), rows.filter((r) => r.lux === null).length);
  assert.equal(h.reduce((s, b) => s + b.lost, 0), C.analyzePackets(rows).lost);
  assert.equal(h.reduce((s, b) => s + b.late, 0), rows.filter(C.isLate).length);
});

test('server gagal dihubungi', () => {
  const s = status([pkt(1, NOW - 10e3)], { error: new Error('x') });
  assert.equal(s.server.state, 'crit');
  const b = status([], { error: new Error('x'), conn: null });
  assert.equal(b.tx.label, 'Tidak diketahui');
  assert.ok(b.rx.parts.every((p) => p.state !== 'wait' && p.state !== 'ok'));
});

test('keterangan hujan mengikuti intensitas', () => {
  assert.equal(C.rainText(0), 'Tidak hujan');
  assert.equal(C.rainText(2), 'Hujan ringan');
  assert.equal(C.rainText(5), 'Hujan sedang');
  assert.equal(C.rainText(20), 'Hujan sedang');
  assert.equal(C.rainText(20.1), 'Hujan lebat');
  assert.equal(C.rainText(null), 'Penakar hujan gagal');
});

test('skala alat ukur: biasa, melebar, dan tekanan di dataran tinggi', () => {
  const range = (kind, v) => { const s = C.gaugeScale(kind, v); return [s.lo, s.hi]; };
  assert.deepEqual(range('pres', 1009), [980, 1040]);
  assert.deepEqual(range('pres', 924), [890, 950]);
  assert.deepEqual(range('rate', 30), [0, 50]);
  assert.deepEqual(range('rate', 130), [0, 200]);
  assert.deepEqual(range('temp', null), [0, 50]);
  assert.deepEqual(range('rssi', -20), [-130, -10]);
  assert.equal(C.gaugePct(25, { lo: 0, hi: 50 }), 50);
  assert.equal(C.gaugePct(-5, { lo: 0, hi: 50 }), 0);
  assert.equal(C.gaugePct(900, { lo: 0, hi: 500 }), 100);
});

test('skala cahaya logaritmik: gelap, ruangan, dan matahari sama-sama terbaca', () => {
  const s = C.gaugeScale('lux', 0);
  assert.equal(C.gaugePct(0, s), 0);
  assert.equal(Math.round(C.gaugePct(100, s)), 40);
  assert.equal(C.gaugePct(120000, s), 100);
  assert.deepEqual(C.gaugeTicks(s).filter((t) => t.label).map((t) => t.label), ['1', '10', '100', '1k', '10k', '100k']);
});

test('garis skala: angka di ujung dan urut dari 0 sampai 100 persen', () => {
  for (const kind of ['temp', 'hum', 'pres', 'rate', 'lux', 'rssi']) {
    const t = C.gaugeTicks(C.gaugeScale(kind, null));
    assert.ok(t[0].label && t[t.length - 1].label, kind);
    assert.equal(Math.round(t[0].pct), 0);
    assert.equal(Math.round(t[t.length - 1].pct), 100);
    for (let i = 1; i < t.length; i++) assert.ok(t[i].pct > t[i - 1].pct, kind);
  }
});

test('BMP280 tanpa kelembapan tetap normal; gagal hanya bila suhu atau tekanan kosong', () => {
  const ok = status([pkt(1, NOW - 60e3), pkt(2, NOW - 10e3)]);
  assert.equal(part(ok.tx, 'BMP280').state, 'ok');
  assert.equal(part(ok.tx, 'BMP280').detail, 'Suhu dan tekanan');
  const bad = status([pkt(1, NOW - 60e3), pkt(2, NOW - 10e3, { pressure_hpa: null })]);
  assert.equal(part(bad.tx, 'BMP280').state, 'warn');
  assert.equal(part(bad.tx, 'BMP280').detail, 'Gagal 1 dari 2 paket');
  assert.deepEqual(C.alerts({ rows: [], latest: pkt(1, NOW), lastRcv: NOW, now: NOW }), []);
});

test('interval paket: paket hilang dan restart tidak mengubah hasil', () => {
  const at = (...x) => x.map(([seq, s]) => ({ seq, t: NOW + s * 1000 }));
  assert.equal(C.packetInterval(at([1, 0], [2, 30], [5, 120], [6, 150])), 30e3);
  assert.equal(C.packetInterval(at([80, 0], [81, 30], [0, 200], [1, 230])), 30e3);
  assert.equal(C.packetInterval(at([1, 0])), null);
  assert.equal(C.packetInterval([]), null);
});
