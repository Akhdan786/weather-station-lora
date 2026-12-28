/*
 * Weather Station LoRa - generator data simulasi.
 * Membuat 7 hari data yang masuk akal lalu terus menambah paket tiap 30-60 detik.
 * Kejadian yang sengaja dimasukkan (relatif terhadap waktu buka halaman):
 *  - satu hujan lebat (~6 jam lalu, puncak > 40 mm/jam) dan dua hujan ringan beberapa hari lalu
 *  - paket hilang acak (~1%), lebih sering saat hujan lebat
 *  - satu TX restart (~10 jam lalu, seq kembali ke 0)
 *  - satu periode Wi-Fi putus 47 menit (~3 jam lalu); datanya masuk menyusul setelah tersambung
 *  - BH1750 gagal terbaca 20 menit (~16 jam lalu) dan DHT22 sesekali gagal
 */
(function (root) {
  'use strict';
  const C = root.WSCalc;
  const MIN = C.MIN, HOUR = C.HOUR, DAY = C.DAY;

  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const round = (v, d) => (v === null ? null : Math.round(v * 10 ** d) / 10 ** d);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  /**
   * opts: { nodeId, now (ms), seed }
   * Kembalian: { rows, advance(nowMs) -> baris baru, events }
   */
  function createSim(opts) {
    const nodeId = opts.nodeId || 'TX01';
    const t0 = opts.now;
    const rnd = mulberry32(opts.seed || 20261222);
    const gauss = () => {
      let u = 0, v = 0;
      while (u === 0) u = rnd();
      while (v === 0) v = rnd();
      return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    };

    const r10 = (t) => Math.round(t / (10 * MIN)) * 10 * MIN;
    const INTERVAL = 30 * 1000, TIP_MM = 0.173; // sama dengan firmware TX
    const events = {
      heavyRain: { start: r10(t0 - 6 * HOUR), dur: 75 * MIN, peak: 60 },
      lightRains: [
        { start: C.dayStart(t0 - 3 * DAY) + 16 * HOUR, dur: 60 * MIN, peak: 6 },
        { start: C.dayStart(t0 - 5 * DAY) + 15 * HOUR, dur: 90 * MIN, peak: 3.5 },
      ],
      restartAt: r10(t0 - 10 * HOUR) + 3 * MIN,
      wifiDown: { start: r10(t0 - 3 * HOUR - 20 * MIN), dur: 47 * MIN },
      luxFail: { start: r10(t0 - 16 * HOUR), dur: 20 * MIN },
    };

    // Intensitas hujan (mm/jam) pada waktu t
    function rainShape(ev, t) {
      const x = (t - ev.start) / ev.dur;
      if (x < 0 || x > 1) return 0;
      // naik cepat, turun perlahan
      const y = x < 0.3 ? x / 0.3 : Math.pow(1 - (x - 0.3) / 0.7, 1.6);
      return ev.peak * y;
    }
    function rainRate(t) {
      let r = rainShape(events.heavyRain, t);
      for (const e of events.lightRains) r += rainShape(e, t);
      return r;
    }
    // Pengaruh hujan pada suhu/cahaya/sinyal: naik saat hujan, meluruh 2 jam sesudahnya
    function rainInfluence(t) {
      let m = 0;
      for (const e of [events.heavyRain, ...events.lightRains]) {
        const strength = Math.min(1, e.peak / 20);
        if (t >= e.start && t <= e.start + e.dur) m = Math.max(m, strength * Math.min(1, (t - e.start) / (20 * MIN)));
        else if (t > e.start + e.dur && t < e.start + e.dur + 2 * HOUR) {
          m = Math.max(m, strength * (1 - (t - e.start - e.dur) / (2 * HOUR)));
        }
      }
      return m;
    }
    const hourOf = (t) => (((t + 7 * HOUR) % DAY) + DAY) % DAY / HOUR;
    const cloudPhase = rnd() * 10;

    let t = t0 - 7 * DAY;
    let seq = 4000 + Math.floor(rnd() * 500);
    let rainAcc = 0;      // hujan yang belum menjadi satu tip
    let tipsToday = 0;
    let tipTimes = [];    // tip dalam 60 menit terakhir
    let rainDay = C.dayKey(t);
    let restarted = false;
    const rows = [];

    // Hujan (tipping bucket), jumlah harian reset pada 00.00 WIB
    function addRain(tm) {
      const dk = C.dayKey(tm);
      if (dk !== rainDay) { rainDay = dk; tipsToday = 0; }
      rainAcc += (rainRate(tm) * INTERVAL) / HOUR;
      while (rainAcc >= TIP_MM) { rainAcc -= TIP_MM; tipsToday++; tipTimes.push(tm); }
      tipTimes = tipTimes.filter((x) => x > tm - HOUR);
    }

    function makePacket(tm) {
      const h = hourOf(tm);
      const day = (tm - (t0 - 7 * DAY)) / DAY;
      const inf = rainInfluence(tm);

      const tempTrue = 27.2 + 3.6 * Math.cos((2 * Math.PI * (h - 14)) / 24) + 0.8 * Math.sin(day * 1.3) - 4.2 * inf;
      const humTrue = clamp(100 - (tempTrue - 20) * 3.1 + 10 * inf, 45, 98.5);
      const pres = 1009.4 + 1.2 * Math.cos((4 * Math.PI * (h - 10)) / 24) + 1.6 * Math.sin((2 * Math.PI * day) / 5) - 1.2 * inf;
      let lux = 0;
      if (h > 6 && h < 18) {
        const sun = Math.pow(Math.sin((Math.PI * (h - 6)) / 12), 1.3);
        const cloud = 0.55 + 0.45 * Math.abs(Math.sin(day * 2.1 + h * 0.7 + cloudPhase));
        lux = sun * 72000 * cloud * (1 - 0.85 * inf);
      }

      const pkt = {
        node_id: nodeId,
        seq,
        t: tm,
        temp_bme: round(tempTrue + 0.05 * gauss(), 2), // BMP280
        hum_bme: null,                                 // BMP280 tidak mengukur kelembapan
        pressure_hpa: round(pres + 0.08 * gauss(), 2),
        temp_dht: round(tempTrue + 0.4 + 0.15 * gauss(), 1),
        hum_dht: round(clamp(humTrue - 2.5 + 0.6 * gauss(), 0, 100), 1),
        lux: round(clamp(lux * (1 + 0.03 * gauss()), 0, 65535), 2),
        rain_rate_mmh: round(tipTimes.length * TIP_MM, 3), // jumlah 60 menit terakhir
        rain_today_mm: round(tipsToday * TIP_MM, 3),
        rssi: Math.round(-93 + 2 * gauss() - 5 * inf),
        snr: round(7 + 1.5 * gauss() - 3 * inf, 1),
      };
      // kegagalan sensor
      if (rnd() < 0.006) { pkt.temp_dht = null; pkt.hum_dht = null; }
      if (rnd() < 0.001) { pkt.temp_bme = null; pkt.pressure_hpa = null; }
      if (tm >= events.luxFail.start && tm < events.luxFail.start + events.luxFail.dur) pkt.lux = null;

      const tT = pkt.temp_dht, hT = pkt.hum_dht;
      pkt.dew_point = round(C.dewPoint(tT, hT), 2);
      pkt.heat_index = round(C.heatIndex(tT, hT), 2);

      // waktu terima: normalnya 1-3 detik; saat Wi-Fi putus masuk menyusul setelah tersambung
      const w = events.wifiDown;
      if (tm >= w.start && tm < w.start + w.dur) {
        const idx = Math.floor((tm - w.start) / 1000);
        pkt.rcv = w.start + w.dur + 25 * 1000 + Math.floor(idx / 50) * 1500 + (idx % 50) * 10;
      } else {
        pkt.rcv = tm + 1000 + Math.floor(rnd() * 2000);
      }
      pkt.measured_at = new Date(pkt.t).toISOString();
      pkt.received_at = new Date(pkt.rcv).toISOString();
      return pkt;
    }

    function step() {
      const tm = t;
      // TX restart: jeda boot ~100 detik, seq mulai dari 0 lagi
      if (!restarted && tm >= events.restartAt) {
        restarted = true;
        seq = 0;
        t = tm + 100 * 1000;
        return null;
      }
      const lossP = 0.012 + 0.05 * (rainRate(tm) > 20 ? 1 : 0);
      addRain(tm); // juga saat paket hilang
      const pkt = rnd() < lossP ? null : makePacket(tm);
      seq++;
      t = tm + INTERVAL;
      return pkt;
    }

    /** Hasilkan semua paket yang sudah diterima server sampai nowMs. */
    let pending = [];
    function advance(nowMs) {
      while (t <= nowMs) {
        const p = step();
        if (p) pending.push(p);
      }
      const ready = pending.filter((p) => p.rcv <= nowMs);
      pending = pending.filter((p) => p.rcv > nowMs);
      for (const p of ready) {
        p.id = rows.length + 1;
        rows.push(p);
      }
      if (ready.length) rows.sort((a, b) => a.t - b.t);
      return ready;
    }

    advance(t0);
    return { rows, advance, events, nodeId };
  }

  /**
   * Pilihan ?suasana=: menimpa cahaya dan hujan beberapa jam terakhir, juga pada paket berikutnya.
   * day = dianggap pukul 07.00-17.00 atau tidak, karena jam sebenarnya bisa berbeda. stop = paket berhenti sejak sekian lama.
   */
  const SCENES = {
    cerah: { day: true, lux: 48200 },
    mendung: { day: true, lux: 3150 },
    hujan: { day: true, lux: 2400, rain: 26 },         // rain = tip per jam
    'hujan-lebat': { day: true, lux: 950, rain: 200 },
    malam: { day: false, lux: 0.8 },
    gelap: { day: true, lux: 4 },
    kosong: { stop: 12 * MIN },
  };
  function applyScene(sim, name, now) {
    const s = Object.prototype.hasOwnProperty.call(SCENES, name) ? SCENES[name] : null;
    if (!s) return;
    if (s.stop) {
      const old = sim.rows.filter((r) => r.rcv <= now - s.stop);
      sim.rows.splice(0, Infinity, ...old);
      sim.advance = () => [];
      return;
    }
    const lit = now - 140 * MIN, wet = now - 65 * MIN;
    const tips = (a, b) => Math.floor((Math.max(0, b - wet) / HOUR) * s.rain) - Math.floor((Math.max(0, a - wet) / HOUR) * s.rain);
    const paint = (r) => {
      if (r.t >= lit) r.lux = round(s.lux * (1 + 0.03 * Math.sin(r.t / 47000)), 2);
      if (s.rain && r.t >= wet) {
        r.rain_rate_mmh = round(tips(r.t - HOUR, r.t) * 0.173, 3);
        r.rain_today_mm = round(r.rain_today_mm + tips(C.dayStart(r.t), r.t) * 0.173, 3);
      }
      return r;
    };
    sim.rows.forEach(paint);
    const next = sim.advance;
    sim.advance = (nowMs) => next(nowMs).map(paint);
    sim.day = s.day;
  }

  root.WSSim = { createSim, applyScene };
  if (typeof module === 'object' && module.exports) module.exports = root.WSSim;
})(typeof globalThis !== 'undefined' ? globalThis : this);
