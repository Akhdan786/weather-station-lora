/* Weather Station LoRa - logika tampilan dasbor */
(function () {
  'use strict';

  const C = window.WSCalc;
  const { HOUR, DAY, MIN } = C;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const icon = (name) => '<svg class="ic" aria-hidden="true"><use href="#i-' + name + '"/></svg>';

  /* ---------- Konfigurasi dan mode ---------- */

  const cfg = Object.assign({
    STATION_NAME: 'Weather Station', STATION_LOCATION: '', NODE_ID: 'TX01', SUPABASE_URL: '', SUPABASE_PUBLISHABLE_KEY: '',
  }, window.WS_CONFIG || {});
  for (const k of Object.keys(cfg)) cfg[k] = String(cfg[k] == null ? '' : cfg[k]).trim();
  if (!cfg.NODE_ID) cfg.NODE_ID = 'TX01';

  const params = new URLSearchParams(location.search);
  const configEmpty = !cfg.SUPABASE_URL || !cfg.SUPABASE_PUBLISHABLE_KEY;
  const DEMO = params.get('demo') === '1' || configEmpty;
  // ?node=TEST menampilkan node lain (misalnya data uji) tanpa mengubah halaman utama.
  const HOME_NODE = cfg.NODE_ID;
  const nodeParam = params.get('node');
  if (!DEMO && nodeParam && /^[A-Za-z0-9_-]{1,32}$/.test(nodeParam)) cfg.NODE_ID = nodeParam;
  const OTHER_NODE = cfg.NODE_ID !== HOME_NODE;

  const TABLE_PAGE = 20;
  const RETRY_MS = 30 * 1000;
  const RANGE_TEXT = { today: 'Hari ini', '24h': '24 jam', '7d': '7 hari' };
  const RIBBON_COLS = 'id,node_id,seq,measured_at,received_at,rain_rate_mmh,temp_bme,hum_bme,pressure_hpa,temp_dht,hum_dht,lux,dew_point,heat_index,rain_today_mm,rssi,snr';

  const state = {
    range: readPref('ws-range', ['today', '24h', '7d'], '24h'),
    tab: 'temp',
    status: 'loading',      // loading | ready | empty | error
    error: null,            // Error terakhir (bisa ada bersamaan dengan data lama)
    errorAt: null,
    conn: null,             // realtime | polling | sim
    data: null,
    tablePage: 0,
    refreshing: false,
    pending: false,
    lastRefresh: 0,
    timer: null,
    retryTimer: null,
    stale: false,
    lastKey: null,          // paket terakhir yang sudah tampil, untuk animasi paket baru
    animateChart: true,     // grafik hanya bergerak saat pertama tampil atau saat tab/rentang diganti
  };

  function readPref(key, allowed, dflt) {
    try { const v = localStorage.getItem(key); return allowed.includes(v) ? v : dflt; } catch (e) { return dflt; }
  }
  function writePref(key, v) { try { localStorage.setItem(key, v); } catch (e) { /* abaikan */ } }

  /* ---------- Sumber data ---------- */

  let src = null;
  let srcError = null;
  try {
    src = DEMO ? new window.WSSource.SimSource(cfg) : new window.WSSource.SupabaseSource(cfg);
  } catch (e) {
    srcError = e;
  }

  /* ---------- Penjadwalan pembaruan (maks. sekali per detik) ---------- */

  function scheduleRefresh() {
    if (state.timer) return;
    const wait = Math.max(0, 1000 - (Date.now() - state.lastRefresh));
    state.timer = setTimeout(() => { state.timer = null; refresh(); }, wait);
  }

  async function refresh() {
    if (!src) return;
    if (state.refreshing) { state.pending = true; return; }
    state.refreshing = true;
    state.lastRefresh = Date.now();
    clearTimeout(state.retryTimer);
    try {
      const now = Date.now();
      const w = C.rangeWindow(state.range, now);
      const from24 = now - DAY;
      const [latest, lastRcv, buckets, rows24, table] = await Promise.all([
        src.latest(),
        src.lastReceived(),
        src.summary(w.from, w.to, w.bucketSec),
        src.all(from24, now + 10 * MIN, RIBBON_COLS),
        src.page(w.from, w.to, { asc: false, offset: state.tablePage * TABLE_PAGE, limit: TABLE_PAGE + 1 }),
      ]);
      const hourAgo = latest ? await src.near(latest.t - HOUR, 15 * MIN) : null;
      state.data = { now, w, range: state.range, latest, lastRcv, hourAgo, buckets, rows24, table };
      state.status = latest ? 'ready' : 'empty';
      state.error = null;
    } catch (e) {
      console.error(e);
      state.error = e;
      state.errorAt = Date.now();
      if (!state.data) state.status = 'error';
      state.retryTimer = setTimeout(refresh, RETRY_MS);
    } finally {
      state.refreshing = false;
    }
    renderAll();
    if (state.pending) { state.pending = false; scheduleRefresh(); }
  }

  /* ---------- Render: kerangka ---------- */

  function renderFrame() {
    const name = cfg.STATION_NAME || 'Weather Station';
    $('stationName').textContent = name;
    $('stationSub').textContent = cfg.STATION_LOCATION || '';
    $('stationSub').hidden = !cfg.STATION_LOCATION;
    document.title = (DEMO ? '[Simulasi] ' : OTHER_NODE ? '[' + cfg.NODE_ID + '] ' : '') + name;
    if (DEMO || OTHER_NODE) {
      const home = '<a href="' + esc(location.pathname) + '">Lihat data stasiun</a>';
      $('modePill').hidden = false;
      $('modePill').textContent = DEMO ? 'Simulasi' : cfg.NODE_ID;
      $('modeBanner').hidden = false;
      $('modeBanner').innerHTML = DEMO
        ? '<strong>Data simulasi</strong>' + (configEmpty ? 'SUPABASE_URL atau SUPABASE_PUBLISHABLE_KEY di config.js kosong.' : 'Bukan dari stasiun. ' + home)
        : '<strong>Node ' + esc(cfg.NODE_ID) + '</strong>' + home;
    }
    for (const b of document.querySelectorAll('.seg button')) b.setAttribute('aria-pressed', String(b.dataset.range === state.range));
    for (const b of document.querySelectorAll('.tabs button')) b.setAttribute('aria-pressed', String(b.dataset.tab === state.tab));
    renderThemeBtn();
  }

  function renderAll() {
    const d = state.data;
    state.stale = isStale(d);
    $('main').classList.toggle('is-empty', !(d && d.buckets.length) && state.status !== 'loading');
    renderStateMsg();
    renderNow();
    renderDevices();
    renderLine(d);
    renderLora(d);
    renderRain(d);
    renderRibbon(d);
    renderTable(d);
    state.animateChart = false;
    announcePacket(d);
    tick();
  }

  function isStale(d) { return !!(d && d.lastRcv && Date.now() - d.lastRcv > C.STALE_MS); }

  /** Bagian yang bergantung pada waktu sekarang, bukan hanya pada data. */
  function renderNow() {
    const d = state.data;
    $('kondisi').classList.toggle('is-old', state.stale);
    renderCurrent(d);
    const list = parameters(d);
    renderGauges(d, list);
    renderReadings(d, list);
    renderEvents(d);
  }

  /* ---------- Pesan keadaan ---------- */

  function renderStateMsg() {
    const el = $('stateMsg');
    const d = state.data;
    let title = '', body = '', retry = true;
    if (srcError) { title = 'Gagal terhubung'; body = srcError.message; retry = false; }
    else if (state.status === 'error') { title = 'Gagal terhubung ke Supabase'; body = state.error.message + ' Dicoba ulang tiap 30 detik.'; }
    else if (state.error && d) { title = 'Gagal memperbarui data'; body = state.error.message + ' Data terakhir dimuat ' + C.hhmm(d.now) + '.'; }
    el.hidden = !title;
    el.innerHTML = title ? '<strong>' + esc(title) + '</strong>' + esc(body) +
      (retry ? '<button type="button" class="linkish" data-act="retry">Coba lagi</button>' : '') +
      (DEMO || d ? '' : '<a href="?demo=1">Lihat data simulasi</a>') : '';
  }

  /* ---------- Kondisi saat ini ---------- */

  const setText = (id, t) => { const e = $(id); if (e.textContent !== t) e.textContent = t; };
  const kvHtml = (rows) => rows.map(([k, v]) => '<div><dt>' + k + '</dt><dd>' + v + '</dd></div>').join('');

  function valueHtml(v, d, unit) {
    return C.isNum(v) ? C.fmt(v, d) + '<span class="unit">' + unit + '</span>' : '-';
  }

  function renderCurrent(d) {
    const L = d && d.latest;
    setText('nowTime', L ? 'Diukur ' + C.dateTime(L.t) + ' WIB' : '');
    if (L) { setText('cond', state.stale ? 'Data terakhir ' + C.when(L.t, Date.now()) : C.rainText(L.rain_rate_mmh)); return; }
    const failed = srcError || state.status === 'error', loading = state.status === 'loading';
    $('cond').innerHTML = failed ? 'Data tidak tersedia' : loading ? 'Memuat data'
      : 'Belum ada data dari ' + esc(cfg.NODE_ID) + (DEMO ? '' : '<a href="?demo=1">Lihat data simulasi</a>');
  }

  /** Daftar parameter untuk gauge dan tabel. Yang punya `gauge` tampil di keduanya. */
  function parameters(d) {
    const L = d && d.latest, H = d && d.hourAgo, rows24 = d ? d.rows24 : [];
    const temp = C.pickTemp(L), hum = C.pickHum(L);
    const via = (p) => (p.src === 'DHT22' ? ' (DHT22)' : '');
    // rain_today_mm hanya berlaku untuk hari (WIB) paket terakhir
    const sameDay = L && C.dayKey(L.t) === C.dayKey(Date.now());
    return [
      { name: 'Suhu' + via(temp), unit: '\u00b0C', d: 1, v: temp.v, delta: C.deltaSame(L, H, C.pickTemp), pick: (r) => C.pickTemp(r).v, gauge: 'temp' },
      { name: 'Terasa', unit: '\u00b0C', d: 1, f: 'heat_index' },
      { name: 'Kelembapan' + via(hum), unit: '%', d: 0, v: hum.v, delta: C.deltaSame(L, H, C.pickHum), pick: (r) => C.pickHum(r).v, gauge: 'hum' },
      { name: 'Titik embun', unit: '\u00b0C', d: 1, f: 'dew_point' },
      { name: 'Tekanan', unit: 'hPa', d: 1, f: 'pressure_hpa', gauge: 'pres' },
      { name: 'Cahaya', unit: 'lx', d: 0, f: 'lux', gauge: 'lux' },
      { name: 'Intensitas hujan', unit: 'mm/jam', d: 1, f: 'rain_rate_mmh', gauge: 'rate', limit: C.HEAVY_RAIN_MMH },
      { name: 'Hujan hari ini', unit: 'mm', d: 1, f: 'rain_today_mm', v: sameDay ? L.rain_today_mm : null, delta: L ? C.rainSince(rows24, L.t - HOUR) : null, total: true, gauge: 'rain' },
    ].map((p) => {
      const pick = p.pick || ((r) => r[p.f]);
      return Object.assign({}, p, {
        pick,
        v: p.v !== undefined ? p.v : L ? L[p.f] : null,
        delta: p.delta !== undefined ? p.delta : L && H && C.isNum(L[p.f]) && C.isNum(H[p.f]) ? L[p.f] - H[p.f] : null,
        mm: p.total ? null : C.minMax(rows24, pick),
      });
    });
  }

  /* ---------- Gauge ---------- */

  // Busur 240 derajat, pusat (80, 78). pathLength 100 membuat posisi pada busur sama dengan persen skala.
  const polar = (r, pct) => { const a = ((150 + 2.4 * pct) * Math.PI) / 180; return (80 + r * Math.cos(a)).toFixed(1) + ' ' + (78 + r * Math.sin(a)).toFixed(1); };
  const arc = (r) => 'M' + polar(r, 0) + 'A' + r + ' ' + r + ' 0 1 1 ' + polar(r, 100);

  function renderGauges(d, list) {
    const host = $('gauges');
    const items = list.filter((p) => p.gauge);
    if (!host.children.length) {
      host.innerHTML = items.map(() => '<div class="gauge"><h3></h3><svg viewBox="0 6 160 118" role="img">' +
        '<path class="g-track" d="' + arc(58) + '"/><path class="g-val" pathLength="100" stroke-dasharray="0 200" d="' + arc(58) + '"/>' +
        '<path class="g-span" pathLength="100" d="' + arc(67) + '"/><path class="g-lim"/>' +
        '<text class="g-num" x="80" y="84"></text><text class="g-unit" x="80" y="101"></text>' +
        '<text class="g-lo" x="30" y="122"></text><text class="g-hi" x="130" y="122"></text></svg></div>').join('');
    }
    items.forEach((p, i) => {
      const el = host.children[i], q = (c) => el.querySelector(c);
      const s = C.gaugeScale(p.gauge, p.v), pct = (v) => C.gaugePct(v, s);
      const lo = p.mm ? pct(p.mm.lo) : 0, hi = p.mm ? pct(p.mm.hi) : 0;
      el.classList.toggle('over', !!p.limit && C.isNum(p.v) && p.v > p.limit);
      q('h3').textContent = p.name;
      q('.g-val').setAttribute('stroke-dasharray', (C.isNum(p.v) ? pct(p.v).toFixed(1) : 0) + ' 200');
      q('.g-span').setAttribute('stroke-dasharray', '0 ' + lo.toFixed(1) + ' ' + (hi - lo).toFixed(1) + ' 200');
      q('.g-lim').setAttribute('d', p.limit ? 'M' + polar(51, pct(p.limit)) + 'L' + polar(65, pct(p.limit)) : '');
      q('.g-num').textContent = C.fmt(p.v, p.d);
      q('.g-unit').textContent = p.unit;
      q('.g-lo').textContent = C.fmt(s.lo, 0);
      q('.g-hi').textContent = C.fmt(s.hi, 0);
      q('svg').setAttribute('aria-label', p.name + ' ' + (C.isNum(p.v) ? C.fmt(p.v, p.d) + ' ' + p.unit : 'tidak ada data') + ', skala ' + C.fmt(s.lo, 0) + ' sampai ' + C.fmt(s.hi, 0));
    });
  }

  /* ---------- Rincian ---------- */

  /** Garis kecil 24 jam: rata-rata per 30 menit, terputus jika tidak ada data. */
  function sparkHtml(rows, pick, now) {
    const N = 48, W = 118, H = 24, from = now - DAY;
    const sum = new Array(N).fill(0), n = new Array(N).fill(0);
    for (const r of rows) {
      const v = pick(r), i = Math.min(N - 1, Math.floor(((r.t - from) / DAY) * N));
      if (i >= 0 && C.isNum(v)) { sum[i] += v; n[i]++; }
    }
    const vals = sum.map((s, i) => (n[i] ? s / n[i] : null));
    const mm = C.minMax(vals, (v) => v);
    if (!mm) return '';
    let path = '', pen = false;
    vals.forEach((v, i) => {
      if (v === null) { pen = false; return; }
      const at = ((i / (N - 1)) * W).toFixed(1) + ' ' + (H - 2 - (mm.hi > mm.lo ? ((v - mm.lo) / (mm.hi - mm.lo)) * (H - 4) : 0)).toFixed(1);
      path += pen ? 'L' + at : 'M' + at + 'L' + at;
      pen = true;
    });
    return '<svg class="spark" viewBox="0 0 ' + W + ' ' + H + '" aria-hidden="true"><path d="' + path + '"/></svg>';
  }

  function renderReadings(d, list) {
    const now = Date.now(), rows24 = d ? d.rows24 : [];
    $('readings').innerHTML = list.map((p) =>
      '<tr><td>' + p.name + '</td><td class="num val">' + C.fmt(p.v, p.d) + '<span class="unit">' + p.unit + '</span></td>' +
      '<td class="num dim">' + C.fmtDelta(p.delta, p.d) + '</td>' +
      '<td class="num dim c-min">' + (p.mm ? C.fmt(p.mm.lo, p.d) : '-') + '</td><td class="num dim">' + (p.mm ? C.fmt(p.mm.hi, p.d) : '-') + '</td>' +
      '<td class="c-spark">' + sparkHtml(rows24, p.pick, now) + '</td></tr>').join('');
  }

  /* ---------- Peringatan dan kejadian ---------- */

  const logItem = (time, title, detail, level) => '<li class="' + (level || '') + '"><time>' + time + '</time><div><b>' + esc(title) + '</b><span>' + esc(detail) + '</span></div></li>';

  function renderEvents(d) {
    const now = Date.now();
    const none = (t) => '<li class="none">' + t + '</li>';
    if (!d || !d.latest) {
      $('alertList').innerHTML = none(emptyText());
      $('activityList').innerHTML = '';
      return;
    }
    const clock = (t) => (now - t < DAY ? C.hhmm(t) : C.dayMonth(t));
    const alerts = C.alerts({ rows: d.rows24, latest: d.latest, lastRcv: d.lastRcv, now });
    $('alertList').innerHTML = alerts.length
      ? alerts.map((a) => logItem(a.kind === 'loss' ? '' : clock(a.t), a.title, a.detail, a.level)).join('')
      : none('Tidak ada peringatan');
    const acts = C.activities(d.rows24);
    const shown = acts.slice(0, Math.max(2, 6 - alerts.length));
    $('activityList').innerHTML = shown.map((a) => logItem(clock(a.t), a.title, a.detail)).join('') +
      (acts.length > shown.length ? none('+' + (acts.length - shown.length) + ' kejadian lain') : '');
  }

  /* ---------- Status TX, RX, server ---------- */

  const STRIP_WORD = { LORA: 'hilang', WIFI: 'susulan' };

  function stripHtml(p) {
    return '<div class="strip" aria-hidden="true">' + p.strip.map((b) => {
      const minor = p.key === 'LORA' && b.bad / (b.n + b.bad) <= C.LOSS_LIMIT_PCT / 100; // hilang di bawah batas 5% masih wajar
      const cls = !b.n && !b.bad ? 'none' : b.bad && !minor ? 'some' : '';
      return '<i class="' + cls + '" title="' + C.hhmm(b.from) + '\u2013' + C.hhmm(b.to) + ': ' +
        (cls === 'none' ? 'tidak ada paket' : b.n + ' paket' + (b.bad ? ', ' + b.bad + ' ' + (STRIP_WORD[p.key] || 'gagal') : '')) + '"></i>';
    }).join('') + '</div>';
  }
  function partsHtml(parts) {
    return parts.map((p) => '<li><span class="pn">' + p.name + '</span><span class="st ' + p.state + '">' + esc(p.label) + '</span>' +
      '<span class="pd">' + esc(p.detail) + '</span>' + (p.strip && p.strip.some((b) => b.n) ? stripHtml(p) : '') + '</li>').join('');
  }

  function renderDevices() {
    const d = state.data;
    const err = srcError || state.error;
    const s = C.deviceStatus({ rows: d ? d.rows24 : [], latest: d && d.latest, lastRcv: d && d.lastRcv, now: Date.now(), conn: err && !d ? null : state.conn, error: err });
    const L = d && d.latest;
    for (const [id, u] of [['tx', s.tx], ['rx', s.rx], ['sv', s.server]]) {
      $(id + 'Chip').className = 'st ' + u.state;
      setText(id + 'Chip', u.label);
      $(id + 'Parts').innerHTML = partsHtml(u.parts);
    }
    const live = !!L && !s.stale;
    $('flow').classList.toggle('is-on', live && !err);
    setText('sigText', 'LoRa 433 MHz' + (live && C.isNum(L.rssi) ? ', ' + C.fmt(L.rssi, 0) + ' dBm' : ''));
    setText('netText', 'Wi-Fi' + (live && C.isNum(s.delay) ? ', ' + Math.max(0, Math.round(s.delay / 1000)) + ' detik' : ''));
    const none = err ? 'Data tidak tersedia' : state.status === 'loading' ? 'Memuat data' : 'Belum ada paket';
    setText('txLine', L ? 'Paket ' + (C.isNum(L.seq) ? L.seq.toLocaleString('id-ID') : '-') + ', diukur ' + C.when(L.t, Date.now()) : none);
    setText('svLine', d ? 'Diperbarui ' + C.hhmmss(d.now) : none);
  }

  /** Jalankan animasi paket hanya saat paket yang benar-benar baru tiba. */
  function announcePacket(d) {
    const L = d && d.latest;
    const key = L ? L.t + ':' + L.seq : null;
    const fresh = key && state.lastKey && key !== state.lastKey;
    if (key) state.lastKey = key;
    if (!fresh || document.hidden) return;
    const f = $('flow');
    f.classList.remove('go');
    void f.offsetWidth; // mulai ulang animasi
    f.classList.add('go');
  }

  /* ---------- Warna tema untuk grafik ---------- */

  function theme() {
    const cs = getComputedStyle(document.documentElement);
    const v = (n) => cs.getPropertyValue(n).trim();
    return { ink: v('--ink'), muted: v('--muted'), line: v('--line'), card: v('--card'), track: v('--track'),
      bme: v('--bme'), dht: v('--dht'), lux: v('--lux'), rain: v('--rain'), late: v('--warn-mark') };
  }

  const FONT = '"IBM Plex Sans", "Segoe UI", system-ui, sans-serif';
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const charts = {};
  function chart(id) {
    if (!window.echarts) return null;
    if (!charts[id]) {
      charts[id] = window.echarts.init($(id), null, { renderer: 'canvas' });
      new ResizeObserver(() => charts[id] && charts[id].resize()).observe($(id));
    }
    return charts[id];
  }
  function chartMsg(id, text) {
    const host = $(id);
    let m = host.querySelector('.chart-msg');
    if (!text) { if (m) m.remove(); return; }
    if (!m) { m = document.createElement('div'); m.className = 'chart-msg'; host.appendChild(m); }
    m.textContent = text;
  }
  function noChartLib(id) {
    if (window.echarts) return false;
    chartMsg(id, 'Grafik gagal dimuat. Periksa koneksi internet.');
    return true;
  }
  function emptyText() {
    if (srcError || state.status === 'error') return 'Data tidak tersedia';
    if (state.status === 'loading') return 'Memuat data';
    return 'Belum ada data';
  }

  /* ---------- Grafik garis ---------- */

  const TABS = {
    temp: { unit: '\u00b0C', d: 1, a: 'temp_bme', b: 'temp_dht', name: 'Suhu', color: 'bme' },
    hum: { unit: '%RH', d: 1, a: 'hum_bme', b: 'hum_dht', name: 'Kelembapan', color: 'bme' },
    pres: { unit: 'hPa', d: 1, a: 'pressure_hpa', name: 'Tekanan', label: 'BME280', color: 'bme' },
    lux: { unit: 'lx', d: 0, a: 'lux', name: 'Cahaya', label: 'BH1750', color: 'lux' },
  };

  function renderLine(d) {
    const id = 'lineChart';
    const tab = TABS[state.tab];
    const T = theme();
    const legend = $('lineLegend');
    legend.innerHTML = tab.b
      ? '<span><i style="--k:' + T.bme + '"></i>BME280</span><span><i class="dash" style="--k:' + T.dht + '"></i>DHT22</span>'
      : '<span>' + tab.label + '</span>';
    const main = T[tab.color];
    if (noChartLib(id)) return;
    const c = chart(id);
    const has = d && d.buckets.some((b) => C.isNum(b[tab.a]) || (tab.b && C.isNum(b[tab.b])));
    if (!has) {
      c.clear();
      chartMsg(id, emptyText());
      $('lineNote').textContent = '';
      return;
    }
    chartMsg(id, null);
    const bSec = C.effectiveBucket(d.w.from, d.w.to, d.w.bucketSec);
    const filled = C.fillBuckets(d.buckets, d.w.from, d.w.to, d.w.bucketSec);
    const half = (bSec * 1000) / 2;
    const pt = (f) => filled.map((b) => [b.t + half, C.isNum(b[f]) ? b[f] : null]);
    const is7d = d.range === '7d';

    const series = [{
      name: tab.b ? 'BME280' : tab.label, type: 'line', data: pt(tab.a), showSymbol: false, connectNulls: false,
      lineStyle: { width: 1.8, color: main, join: 'round' }, itemStyle: { color: main }, z: 3,
    }];
    if (tab.b) {
      series.push({
        name: 'DHT22', type: 'line', data: pt(tab.b), showSymbol: false, connectNulls: false,
        lineStyle: { width: 1.8, color: T.dht, type: [5, 3] }, itemStyle: { color: T.dht }, z: 2,
      });
    }
    c.setOption({
      animation: state.animateChart && !calm, animationDuration: 400,
      textStyle: { fontFamily: FONT },
      grid: { left: 8, right: 12, top: 12, bottom: 4, containLabel: true },
      tooltip: {
        trigger: 'axis', backgroundColor: T.card, borderColor: T.line, textStyle: { color: T.ink, fontSize: 12 },
        axisPointer: { type: 'line', lineStyle: { color: T.muted, width: 1 } },
        formatter: (ps) => {
          if (!ps.length) return '';
          const t0 = ps[0].value[0] - half;
          let s = '<div style="font-weight:600;margin-bottom:4px">' + C.dayMonth(t0) + ', ' + C.hhmm(t0) + '\u2013' + C.hhmm(t0 + bSec * 1000) + '</div>';
          for (const p of ps) {
            s += '<div>' + p.marker + p.seriesName + ': <b>' + (C.isNum(p.value[1]) ? C.fmt(p.value[1], tab.d) + ' ' + tab.unit : '-') + '</b></div>';
          }
          return s;
        },
      },
      xAxis: {
        type: 'time', min: d.w.from, max: Math.max(d.now, d.latest ? d.latest.t : 0),
        axisLine: { show: false }, axisTick: { show: false }, splitLine: { show: false },
        minInterval: is7d ? DAY : HOUR,
        axisLabel: { color: T.muted, fontSize: 11, hideOverlap: true, formatter: (v) => (is7d ? C.dayMonth(v) : C.hhmm(v)) },
      },
      yAxis: {
        type: 'value', scale: true,
        axisLabel: { color: T.muted, fontSize: 11, formatter: (v) => C.fmt(v, tab.d === 0 ? 0 : (Math.abs(v) >= 100 ? 0 : 1)) },
        splitLine: { lineStyle: { color: T.line } }, splitNumber: 4,
      },
      series,
    }, true);

    let note = '';
    if (tab.b) {
      const md = C.meanDiff(d.buckets, tab.a, tab.b);
      note = 'Selisih rata-rata BME280 \u2212 DHT22: ' + (C.isNum(md) ? C.fmtDelta(md, 1) + ' ' + tab.unit : '-');
    } else {
      const vals = d.buckets.map((b) => b[tab.a]).filter(C.isNum);
      note = vals.length ? 'Min ' + C.fmt(Math.min(...vals), tab.d) + ' ' + tab.unit + ', maks ' + C.fmt(Math.max(...vals), tab.d) + ' ' + tab.unit : '';
    }
    $('lineNote').textContent = note;
  }

  /* ---------- Sinyal LoRa ---------- */

  function renderLora(d) {
    const el = $('loraList');
    el.classList.toggle('is-old', state.stale);
    const L = d && d.latest;
    const tot = d && d.buckets.length ? C.totals(d.buckets) : null;
    const count = (k) => (tot ? tot[k].toLocaleString('id-ID') : '-');
    const lossBad = tot && tot.lossPct > C.LOSS_LIMIT_PCT;
    $('loraMeta').textContent = tot ? RANGE_TEXT[d.range] : '';
    el.innerHTML = kvHtml([
      ['RSSI terakhir', valueHtml(L && L.rssi, 0, 'dBm')],
      ['RSSI rata-rata', valueHtml(tot && tot.rssiAvg, 0, 'dBm')],
      ['SNR terakhir', valueHtml(L && L.snr, 1, 'dB')],
      ['SNR rata-rata', valueHtml(tot && tot.snrAvg, 1, 'dB')],
      ['Packet loss (batas 5%)', '<span class="' + (lossBad ? 'bad' : '') + '">' + valueHtml(tot && tot.lossPct, 1, '%') + '</span>'],
      ['Paket diterima', count('received')],
      ['Paket hilang', count('lost')],
      ['Paket susulan', count('late')],
    ]);
  }

  /* ---------- Hujan per jam ---------- */

  function renderRain(d) {
    const id = 'rainChart';
    if (noChartLib(id)) return;
    const c = chart(id);
    const T = theme();
    if (!d || !d.buckets.length) {
      c.clear(); chartMsg(id, emptyText()); $('rainMeta').textContent = ''; return;
    }
    const points = d.buckets.map((b) => ({ t: b.t, rain: b.rain_today_last }));
    const hours = C.hourlyRain(points, d.w.from, d.w.to);
    const total = hours.reduce((s, h) => s + (h.mm || 0), 0);
    $('rainMeta').textContent = 'Total ' + C.fmt(total, 1) + ' mm';
    chartMsg(id, hours.some((h) => C.isNum(h.mm)) ? null : emptyText());
    const is7d = d.range === '7d';
    c.setOption({
      animation: state.animateChart && !calm, animationDuration: 400,
      textStyle: { fontFamily: FONT },
      grid: { left: 8, right: 8, top: 24, bottom: 4, containLabel: true },
      tooltip: {
        trigger: 'axis', axisPointer: { type: 'shadow', shadowStyle: { color: T.line, opacity: 0.5 } },
        backgroundColor: T.card, borderColor: T.line, textStyle: { color: T.ink, fontSize: 12 },
        formatter: (ps) => {
          const h = hours[ps[0].dataIndex];
          return '<div style="font-weight:600">' + C.dayMonth(h.t) + ', ' + C.hhmm(h.t) + '\u2013' + C.hhmm(h.t + HOUR) + '</div>' +
            (C.isNum(h.mm) ? C.fmt(h.mm, 1) + ' mm' : 'Tidak ada data');
        },
      },
      xAxis: {
        type: 'category', data: hours.map((h) => h.t),
        axisLine: { lineStyle: { color: T.line } }, axisTick: { show: false },
        axisLabel: {
          color: T.muted, fontSize: 11,
          interval: (i) => {
            const t = hours[i].t, hr = new Date(t + 7 * HOUR).getUTCHours();
            return is7d ? hr === 0 : hr % (hours.length > 14 ? 6 : 2) === 0;
          },
          formatter: (v) => (is7d ? C.dayMonth(Number(v)) : C.hhmm(Number(v))),
        },
      },
      yAxis: {
        type: 'value', minInterval: 1, axisLabel: { color: T.muted, fontSize: 11, formatter: (v) => C.fmt(v, 0) },
        splitLine: { lineStyle: { color: T.line } }, splitNumber: 4,
        name: 'mm', nameTextStyle: { color: T.muted, fontSize: 11, align: 'right' },
      },
      series: [{
        type: 'bar', data: hours.map((h) => h.mm), itemStyle: { color: T.rain, borderRadius: [2, 2, 0, 0] },
        barMaxWidth: 18, barCategoryGap: is7d ? '20%' : '35%',
      }],
    }, true);
  }

  /* ---------- Riwayat paket (pita per jam) ---------- */

  const ribbonState = { rows: [], hours: [], geom: null };

  function renderRibbon(d) {
    const canvas = $('ribbon');
    const wrap = $('ribbonWrap');
    const T = theme();
    const now = Date.now();
    const hStart = C.hourStart(now - 23 * HOUR);
    const from = d && d.range === 'today' ? Math.max(C.dayStart(now), hStart) : hStart;
    const rows = d ? d.rows24.filter((r) => r.t >= from) : [];
    const hours = [];
    for (let h = C.hourStart(from); h <= C.hourStart(now); h += HOUR) hours.push(h);
    ribbonState.rows = rows;
    ribbonState.hours = hours;

    const pk = C.analyzePackets(rows);
    $('ribbonMeta').textContent = d
      ? (from === hStart ? 'Sejak ' + C.hhmm(hStart) + (C.dayKey(hStart) < C.dayKey(now) ? ' kemarin' : '') : 'Hari ini') + ': ' + pk.received.toLocaleString('id-ID') + ' paket, ' +
        pk.lost.toLocaleString('id-ID') + ' hilang' + (C.isNum(pk.lossPct) ? ' (' + C.fmt(pk.lossPct, 1) + '%)' : '')
      : '';
    canvas.setAttribute('aria-label', 'Paket per jam. ' + $('ribbonMeta').textContent);

    const W = Math.max(200, wrap.clientWidth);
    const labelW = 40, rowH = 9, gap = 3;
    const H = rows.length ? hours.length * (rowH + gap) + 4 : 28;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    canvas.style.height = H + 'px';
    const g = canvas.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    const plotW = W - labelW;
    ribbonState.geom = { labelW, rowH, gap, plotW, W, H };
    if (!rows.length) {
      g.fillStyle = T.muted;
      g.font = '13px ' + FONT;
      g.fillText(emptyText(), 0, 16);
      return;
    }
    g.font = '11px ' + FONT;
    g.textBaseline = 'middle';
    hours.forEach((h, i) => {
      const y = 2 + i * (rowH + gap);
      const hr = new Date(h + 7 * HOUR).getUTCHours();
      if (hr % 3 === 0) { g.fillStyle = T.muted; g.fillText(C.hhmm(h), 0, y + rowH / 2); }
      // jalur abu = waktu yang sudah lewat; paket digambar di atasnya, celah = paket hilang
      const elapsed = Math.min(1, Math.max(0, (now - h) / HOUR));
      g.fillStyle = T.track;
      g.beginPath(); g.roundRect(labelW, y, plotW * elapsed, rowH, 0); g.fill();
    });
    const restartT = new Set(pk.restarts.map((r) => r.t));
    for (const r of rows) {
      const i = Math.floor((r.t - hours[0]) / HOUR);
      if (i < 0 || i >= hours.length) continue;
      const x = labelW + Math.floor(((r.t - hours[i]) / HOUR) * plotW) + 0.5;
      const y = 2 + i * (rowH + gap);
      if (restartT.has(r.t)) {
        g.fillStyle = T.ink;
        g.fillRect(x - 1, y - 2, 3, rowH + 4);
      } else {
        g.fillStyle = C.isLate(r) ? T.late : T.rain;
        g.fillRect(x - 0.5, y, 1, rowH);
      }
    }
  }

  function ribbonHover(ev) {
    const tip = $('ribbonTip');
    const s = ribbonState;
    if (!s.geom || !s.rows.length) { tip.hidden = true; return; }
    const rect = $('ribbon').getBoundingClientRect();
    const x = ev.clientX - rect.left, y = ev.clientY - rect.top;
    const { labelW, rowH, gap, plotW } = s.geom;
    const i = Math.floor((y - 2) / (rowH + gap));
    if (i < 0 || i >= s.hours.length || x < labelW) { tip.hidden = true; return; }
    const t = s.hours[i] + ((x - labelW) / plotW) * HOUR;
    let best = null, bd = Infinity;
    for (const r of s.rows) {
      const dd = Math.abs(r.t - t);
      if (dd < bd) { bd = dd; best = r; }
    }
    const tol = (HOUR / plotW) * 6;
    let html;
    if (best && bd <= tol) {
      html = C.hhmmss(best.t) + ', No. ' + best.seq.toLocaleString('id-ID') + (C.isLate(best) ? ', susulan ' + C.hhmm(best.rcv) : '');
    } else {
      html = C.hhmm(t) + ', tidak ada paket';
    }
    tip.textContent = html;
    tip.hidden = false;
    const tx = Math.min(Math.max(0, x + 10), rect.width - tip.offsetWidth);
    tip.style.left = tx + 'px';
    tip.style.top = Math.max(0, y - 34) + 'px';
  }

  /* ---------- Tabel ---------- */

  function renderTable(d) {
    const tb = $('tbody');
    const rows = d ? d.table.slice(0, TABLE_PAGE) : [];
    const more = d ? d.table.length > TABLE_PAGE : false;
    if (!rows.length) {
      tb.innerHTML = '<tr><td class="empty" colspan="13">' + emptyText() + '</td></tr>';
    } else {
      const n = (v, dg) => C.fmt(v, dg);
      tb.innerHTML = rows.map((r) => '<tr>' +
        '<td>' + C.dayMonth(r.t) + ' ' + C.hhmmss(r.t) + '</td>' +
        '<td class="num">' + (C.isNum(r.seq) ? r.seq : '-') + '</td>' +
        '<td class="num">' + n(r.temp_bme, 1) + '</td><td class="num">' + n(r.temp_dht, 1) + '</td>' +
        '<td class="num">' + n(r.hum_bme, 1) + '</td><td class="num">' + n(r.hum_dht, 1) + '</td>' +
        '<td class="num">' + n(r.pressure_hpa, 1) + '</td><td class="num">' + n(r.lux, 0) + '</td>' +
        '<td class="num">' + n(r.rain_today_mm, 1) + '</td><td class="num">' + n(r.rain_rate_mmh, 1) + '</td>' +
        '<td class="num">' + n(r.rssi, 0) + '</td><td class="num">' + n(r.snr, 1) + '</td>' +
        '<td>' + (C.isLate(r) ? '<span class="tag" title="Diterima ' + C.dateTime(r.rcv) + '">Susulan ' + C.hhmm(r.rcv) + '</span>' : '') + '</td>' +
        '</tr>').join('');
    }
    $('prevPage').disabled = !d || state.tablePage === 0;
    $('nextPage').disabled = !d || !more;
    $('pageInfo').textContent = d && rows.length ? 'Halaman ' + (state.tablePage + 1) : '';
    $('csvBtn').disabled = !d || state.status !== 'ready';
    $('csvText').textContent = 'Unduh CSV (' + RANGE_TEXT[state.range].toLowerCase() + ')';
  }

  async function downloadCsv() {
    const btn = $('csvBtn'), txt = $('csvText');
    const d = state.data;
    if (!d) return;
    btn.disabled = true;
    try {
      const rows = await src.all(d.w.from, d.w.to, '*', (n) => { txt.textContent = 'Mengambil ' + n.toLocaleString('id-ID') + ' baris\u2026'; });
      const blob = new Blob([C.toCsv(rows)], { type: 'text/csv;charset=utf-8' });
      const stamp = C.csvTime(Date.now()).replace(/[-: ]/g, '').slice(0, 12);
      const name = (DEMO ? 'SIMULASI_' : '') + 'weather_' + cfg.NODE_ID + '_' + ({ today: 'hari-ini', '24h': '24jam', '7d': '7hari' })[d.range] + '_' + stamp + '.csv';
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
      txt.textContent = rows.length.toLocaleString('id-ID') + ' baris diunduh';
      setTimeout(() => renderTable(state.data), 2500);
    } catch (e) {
      txt.textContent = 'Gagal: ' + (e.message || e);
      setTimeout(() => renderTable(state.data), 5000);
    } finally {
      btn.disabled = false;
    }
  }

  /* ---------- Detak per detik: "Diterima X lalu" dan deteksi data basi ---------- */

  function tick() {
    const d = state.data;
    const recv = $('recv');
    const now = Date.now();
    if (d && d.lastRcv) {
      const age = now - d.lastRcv;
      const stale = isStale(d);
      setText('recvText', stale ? 'Tidak ada data sejak ' + (C.dayKey(d.lastRcv) === C.dayKey(now) ? C.hhmm(d.lastRcv) : C.dayMonth(d.lastRcv)) : 'Diterima ' + C.ago(age));
      setText('rxLine', 'Paket terakhir ' + C.ago(age));
      recv.className = 'recv ' + (stale ? 'stale' : 'live');
      if (stale !== state.stale) {
        state.stale = stale;
        renderNow(); renderDevices(); renderLora(d);
      }
    } else {
      recv.className = 'recv';
      setText('recvText', state.status === 'loading' && !srcError ? 'Memuat' : state.status === 'error' || srcError ? 'Tidak tersambung' : 'Belum ada data');
      setText('rxLine', $('txLine').textContent);
    }
  }

  /* ---------- Tema ---------- */

  function renderThemeBtn() {
    const dark = document.documentElement.getAttribute('data-theme') === 'dark';
    const b = $('themeBtn');
    b.innerHTML = icon(dark ? 'sun' : 'moon');
    b.setAttribute('aria-label', dark ? 'Mode terang' : 'Mode gelap');
    b.title = dark ? 'Mode terang' : 'Mode gelap';
  }
  function toggleTheme() {
    const dark = document.documentElement.getAttribute('data-theme') === 'dark';
    const t = dark ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', t);
    writePref('ws-theme', t);
    renderThemeBtn();
    renderLine(state.data); renderRain(state.data); renderRibbon(state.data);
  }

  /* ---------- Navigasi ---------- */

  function setupNav() {
    const links = [...document.querySelectorAll('.nav-item')];
    const setActive = (id) => links.forEach((a) => a.classList.toggle('active', a.dataset.target === id));
    let lock = 0;
    links.forEach((a) => a.addEventListener('click', (e) => {
      const el = document.getElementById(a.dataset.target);
      if (!el) return;
      e.preventDefault();
      (a.dataset.target === 'kondisi' ? document.body : el).scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
      history.replaceState(null, '', location.search + '#' + a.dataset.target);
      setActive(a.dataset.target);
      lock = Date.now() + 900;
    }));
    const ids = links.map((a) => a.dataset.target);
    const onScroll = () => {
      if (Date.now() < lock) return;
      let cur = ids[0];
      for (const id of ids) {
        const el = document.getElementById(id);
        if (el && el.getBoundingClientRect().top < window.innerHeight * 0.35) cur = id;
      }
      if (window.scrollY < 8) cur = ids[0];
      else if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) cur = ids[ids.length - 1];
      setActive(cur);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    new ResizeObserver(onScroll).observe($('main')); // tinggi halaman berubah setelah data tampil
  }

  /* ---------- Event ---------- */

  function setupEvents() {
    document.querySelectorAll('.seg button').forEach((b) => b.addEventListener('click', () => {
      if (state.range === b.dataset.range) return;
      state.range = b.dataset.range;
      state.animateChart = true;
      state.tablePage = 0;
      writePref('ws-range', state.range);
      renderFrame();
      refresh();
    }));
    document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => {
      state.tab = b.dataset.tab;
      state.animateChart = true;
      renderFrame();
      renderLine(state.data);
      state.animateChart = false;
    }));
    $('themeBtn').addEventListener('click', toggleTheme);
    $('csvBtn').addEventListener('click', downloadCsv);
    $('prevPage').addEventListener('click', () => { if (state.tablePage > 0) { state.tablePage--; refresh(); } });
    $('nextPage').addEventListener('click', () => { state.tablePage++; refresh(); });
    $('stateMsg').addEventListener('click', (e) => { if (e.target.closest('[data-act="retry"]')) refresh(); });
    const rw = $('ribbonWrap');
    rw.addEventListener('mousemove', ribbonHover);
    rw.addEventListener('mouseleave', () => { $('ribbonTip').hidden = true; });
    let rt = null;
    new ResizeObserver(() => { clearTimeout(rt); rt = setTimeout(() => renderRibbon(state.data), 100); }).observe(rw);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) scheduleRefresh(); });
  }

  /* ---------- Mulai ---------- */

  renderFrame();
  setupEvents();
  setupNav();
  renderAll();
  setInterval(tick, 1000);
  // Geser jendela waktu dan kejadian walau tidak ada data baru.
  setInterval(scheduleRefresh, 5 * 60 * 1000);
  if (src) {
    src.subscribe(
      () => scheduleRefresh(),
      (conn) => { state.conn = conn; renderDevices(); }
    );
    refresh();
  }

  // Pegangan untuk pengujian/diagnosis di konsol (tidak mengubah data).
  window.WSApp = { state, renderAll, refresh, scheduleRefresh, src };
})();
