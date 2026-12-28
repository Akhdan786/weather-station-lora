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

  const TABLE_PAGE = window.matchMedia('(max-width: 700px)').matches ? 10 : 20;
  const RETRY_MS = 30 * 1000;
  const HIDE_MS = 60 * 1000; // tab tidak dilihat selama ini: berhenti memperbarui
  const RANGE_TEXT = { today: 'Hari ini', '24h': '24 jam', '7d': '7 hari' };

  const RESET_KEY = 'ws-reset-' + (DEMO ? 'demo' : cfg.NODE_ID);

  const state = {
    reset: readReset(),     // {t, at}: hanya data yang diukur sejak t yang ditampilkan; at = saat tombol ditekan
    range: readPref('ws-range', ['today', '24h', '7d'], '24h'),
    param: readPref('ws-param', ['temp', 'hum', 'pres', 'lux', 'rssi'], 'temp'),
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
    hideTimer: null,
    stale: false,
    animateChart: true,     // grafik hanya bergerak saat pertama tampil atau saat pilihannya diganti
  };

  function readPref(key, allowed, dflt) {
    try { const v = localStorage.getItem(key); return allowed.includes(v) ? v : dflt; } catch (e) { return dflt; }
  }
  function readReset() {
    try {
      const r = JSON.parse(localStorage.getItem(RESET_KEY)), now = Date.now();
      return r && C.isNum(r.t) && C.isNum(r.at) && r.at <= now && r.t > now - 7 * DAY ? r : null;
    } catch (e) { return null; }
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
      if (src.sync) await src.sync();
      const now = Date.now();
      const w = C.rangeWindow(state.range, now), cut = state.reset ? state.reset.t : 0;
      const from24 = Math.max(now - DAY, cut), shortened = cut > w.from;
      w.from = Math.max(w.from, cut);
      const [last, lastRcv, buckets, rows24, table] = await Promise.all([
        src.latest(),
        src.lastReceived(),
        src.summary(w.from, w.to, w.bucketSec),
        src.all(from24, now + 10 * MIN),
        src.page(w.from, w.to, { asc: false, offset: state.tablePage * TABLE_PAGE, limit: TABLE_PAGE + 1 }),
      ]);
      const latest = last && last.t >= cut ? last : null;
      const view = C.fitWindow(w, buckets, rows24, state.range, now);
      if (shortened) view.viewFrom = C.slotStart(view.viewFrom, view.barStep); // sumbu waktu mulai di jam yang bulat
      state.data = { now, range: state.range, latest, lastRcv, rows24, table, ...view };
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
    $('stationName').textContent = $('topName').textContent = name;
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
    $('rangeSel').value = state.range;
    $('tabs').innerHTML = PARAMS.filter((p) => p.key !== 'rain').map((p) => '<button type="button" data-param="' + p.key + '" aria-pressed="' + (p.key === state.param) + '">' + (p.tab || p.name) + '</button>').join('');
    renderThemeBtn();
  }

  function renderAll() {
    const d = state.data;
    state.stale = isStale(d);
    $('main').classList.toggle('is-empty', !(d && d.buckets.length) && state.status !== 'loading');
    renderStateMsg();
    renderReset();
    renderNow();
    renderDevices();
    renderCharts();
    renderTable(d);
    tick();
  }
  function renderCharts() {
    const d = state.data;
    renderLine(d); renderRain(d); renderPackets(d);
    if (fontReady && d) state.animateChart = false;
  }

  function isStale(d) { return !!(d && d.lastRcv && Date.now() - d.lastRcv > C.STALE_MS); }

  /** Bagian yang bergantung pada waktu sekarang, bukan hanya pada data. */
  function renderNow() {
    const d = state.data;
    $('main').classList.toggle('is-old', state.stale);
    renderReadout(d);
    renderCurrent(d);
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

  /* ---------- Reset tampilan: data lama disembunyikan di browser ini, tidak dihapus ---------- */

  function renderReset() {
    const b = $('resetBtn');
    b.hidden = !state.reset && !(state.data && state.data.latest);
    b.textContent = state.reset ? 'Tampilkan semua' : 'Reset';
    b.title = state.reset ? 'Direset ' + C.dateTime(state.reset.at) + ' WIB' : 'Mulai tampilan dari nol. Data tidak dihapus.';
  }
  function toggleReset() {
    const L = state.data && state.data.latest;
    if (!state.reset && !L) return;
    // Batasnya paket terakhir, bukan jam browser, supaya tidak terpengaruh selisih jam TX.
    state.reset = state.reset ? null : { t: L.t + 1, at: Date.now() };
    try {
      if (state.reset) localStorage.setItem(RESET_KEY, JSON.stringify(state.reset)); else localStorage.removeItem(RESET_KEY);
    } catch (e) { /* abaikan */ }
    state.tablePage = 0;
    state.animateChart = true;
    refresh();
  }

  /* ---------- Data terbaru: susunannya mengikuti halaman lokal di TX ---------- */

  const DASH = '-';
  const val = (v, d, unit) => (C.isNum(v) ? C.fmt(v, d) + ' ' + unit : DASH);
  const seconds = (ms) => (C.isNum(ms) ? Math.round(ms / 1000) + ' detik' : DASH);

  /** Hitung mundur paket berikutnya, diperkirakan dari jarak antarpaket. */
  function nextPacket(d) {
    const every = d && C.packetInterval(d.rows24);
    if (!every || isStale(d)) return DASH;
    const left = Math.ceil(Math.min(every, d.lastRcv + every - Date.now()) / 1000);
    return left > 0 ? left + ' detik' : 'Menunggu';
  }

  /** [[judul, gagal?, [[label, nilai, id?], ...]], ...] */
  function readoutGroups(d) {
    const L = (d && d.latest) || {}, has = !!(d && d.latest);
    const bad = (key) => has && C.sensorFailed(L, C.SENSORS.find((s) => s.key === key));
    // rain_today_mm hanya berlaku untuk hari (WIB) paket terakhir
    const today = has && C.dayKey(L.t) === C.dayKey(Date.now()) ? L.rain_today_mm : null;
    const tip = Number(cfg.RAIN_MM_PER_TIP);
    const pk = d && d.rows24.length ? C.analyzePackets(d.rows24) : null;
    return [
      ['', false, [
        ['Tanggal', has ? C.dayMonth(L.t) + ' ' + new Date(L.t + 7 * HOUR).getUTCFullYear() : DASH],
        ['Waktu', has ? C.hhmmss(L.t) + ' WIB' : DASH],
      ]],
      ['DHT22', bad('DHT22'), [['Suhu', val(L.temp_dht, 2, '\u00b0C')], ['Kelembapan', val(L.hum_dht, 2, '%')]]],
      ['BMP280', bad('BMP280'), [['Suhu', val(L.temp_bme, 2, '\u00b0C')], ['Tekanan udara', val(L.pressure_hpa, 2, 'hPa')]]],
      ['BH1750', bad('BH1750'), [['Cahaya', val(L.lux, 2, 'lux')]]],
      ['RAIN GAUGE', false, [
        ...(tip > 0 ? [['Jumlah tip', C.isNum(today) ? Math.round(today / tip) + ' tip' : DASH], ['Kalibrasi', C.fmt(tip, 3) + ' mm/tip']] : []),
        ['Hujan 60 menit', val(L.rain_rate_mmh, 3, 'mm/jam')], ['Hujan hari ini', val(today, 3, 'mm')],
      ]],
      ['DATA TAMBAHAN', false, [
        ['Dew point', val(C.pickDew(has ? L : null), 2, '\u00b0C')], ['Heat index', val(C.pickHeat(has ? L : null), 2, '\u00b0C')],
        ['Selisih suhu', C.isNum(L.temp_dht) && C.isNum(L.temp_bme) ? C.fmtDelta(L.temp_dht - L.temp_bme, 2) + ' \u00b0C' : DASH],
      ]],
      ['LORA', false, [
        ['Status', !has ? DASH : state.stale ? 'Tidak ada paket' : 'Diterima RX'],
        ['Nomor paket', C.isNum(L.seq) ? String(L.seq) : DASH],
        ['Interval', seconds(d && C.packetInterval(d.rows24))],
        ['Paket berikut', nextPacket(d), 'nextPkt'],
        ['RSSI', val(L.rssi, 0, 'dBm')], ['SNR', val(L.snr, 2, 'dB')],
        ['Hilang 24 jam', pk ? pk.lost.toLocaleString('id-ID') + ' dari ' + (pk.received + pk.lost).toLocaleString('id-ID') : DASH],
      ]],
    ];
  }

  function renderReadout(d) {
    const host = $('readout'), L = d && d.latest;
    const old = [...host.querySelectorAll('dd')].map((e) => e.textContent);
    const key = L ? L.t + ':' + L.seq : null;
    const fresh = key && host.dataset.key && host.dataset.key !== key; // sorot perubahan hanya saat paket baru
    let n = 0;
    host.innerHTML = readoutGroups(d).map(([title, bad, rows]) => '<div class="ro">' +
      (title ? '<h3>[' + title + ']' + (bad ? ' <span>GAGAL</span>' : '') + '</h3>' : '') + '<dl>' +
      rows.map(([k, v, id]) => {
        const changed = fresh && !id && old[n] !== v;
        n++;
        return '<div><dt>' + k + '</dt><dd' + (id ? ' id="' + id + '"' : '') + (changed ? ' class="chg"' : '') + '>' + esc(v) + '</dd></div>';
      }).join('') + '</dl></div>').join('');
    if (key) host.dataset.key = key;
    $('copyBtn').disabled = !L;
  }

  /** Salin sebagai teks polos dengan titik dua sejajar. */
  async function copyReadout() {
    const text = [cfg.STATION_NAME + ' ' + cfg.NODE_ID + (DEMO ? ' (SIMULASI)' : '')].concat(readoutGroups(state.data).flatMap(([title, bad, rows]) =>
      (title ? ['[' + title + ']' + (bad ? ' GAGAL' : '')] : []).concat(rows.filter((r) => !r[2]).map(([k, v]) => k.padEnd(15) + ': ' + v)))).join('\n');
    const b = $('copyBtn');
    try { await navigator.clipboard.writeText(text); b.textContent = 'Tersalin'; } catch (e) { b.textContent = 'Gagal menyalin'; }
    setTimeout(() => { b.textContent = 'Salin'; }, 2000);
  }

  /* ---------- Parameter: dipakai kartu, rentang 24 jam, dan grafik ---------- */

  // over/under: batas mulai merah. span/tick/cap: lihat WSCalc.axisRange.
  const PARAMS = [
    { key: 'temp', name: 'Suhu', unit: '\u00b0C', d: 1, pick: (r) => C.pickTemp(r).v, f: 'temp_bme', src: 'BMP280', f2: 'temp_dht', src2: 'DHT22', span: 4, tick: 1 },
    { key: 'hum', name: 'Kelembapan', unit: '%', d: 0, f: 'hum_dht', src: 'DHT22', span: 10, tick: 5, cap: 100 },
    { key: 'pres', name: 'Tekanan', unit: 'hPa', d: 1, f: 'pressure_hpa', src: 'BMP280', span: 4, tick: 2 },
    { key: 'rain', name: 'Hujan', unit: 'mm/jam', d: 2, f: 'rain_rate_mmh', over: C.HEAVY_RAIN_MMH },
    { key: 'lux', name: 'Cahaya', unit: 'lux', d: 0, f: 'lux', src: 'BH1750' },
    { key: 'rssi', name: 'Sinyal LoRa', tab: 'Sinyal', unit: 'dBm', d: 0, f: 'rssi', src: 'RSSI di RX', under: C.WEAK_RSSI, span: 10, tick: 5 },
  ];
  for (const p of PARAMS) if (!p.pick) p.pick = (r) => r[p.f];

  /* ---------- Kondisi saat ini ---------- */

  const setText = (id, t) => { const e = $(id); if (e.textContent !== t) e.textContent = t; };
  function renderCurrent(d) {
    const L = d && d.latest, now = Date.now(), rows24 = d ? d.rows24 : [];
    setText('nowTime', L ? (state.stale ? '' : 'Diukur ' + C.dateTime(L.t) + ' WIB')
      : state.reset && d ? 'Direset ' + C.when(state.reset.at, now) + '. Data lama tetap tersimpan.' : '');
    if (L) setText('cond', state.stale ? 'Data terakhir ' + C.when(L.t, now) : C.rainText(L.rain_rate_mmh));
    else {
      const failed = srcError || state.status === 'error', loading = state.status === 'loading';
      $('cond').innerHTML = failed ? 'Data tidak tersedia' : loading ? 'Memuat data' : state.reset ? 'Menunggu data baru'
        : 'Belum ada data dari ' + esc(cfg.NODE_ID) + (DEMO ? '' : '<a href="?demo=1">Lihat data simulasi</a>');
    }

    const host = $('cards'), today = L && C.dayKey(L.t) === C.dayKey(now) ? L.rain_today_mm : null;
    if (!host.children.length) host.innerHTML = PARAMS.map((p) => '<div class="card"><h2>' + p.name + ' <small>' + p.unit + '</small></h2><div class="val"></div><div class="diff"></div><svg class="dial" viewBox="0 0 110 92" aria-hidden="true"></svg></div>').join('');
    PARAMS.forEach((p, i) => {
      const el = host.children[i], v = L ? p.pick(L) : null, has = C.isNum(v);
      el.classList.toggle('over', has && (v > p.over || v < p.under));
      el.querySelector('.val').textContent = C.fmt(v, p.d);
      el.querySelector('.diff').innerHTML = p.key === 'rain'
        ? (C.isNum(today) ? 'Hari ini ' + C.fmt(today, 1) + '\u00a0mm' : '')
        : trend(state.stale ? null : C.hourChange(rows24, L, p.pick), p.d);
      drawDial(el.querySelector('.dial'), p, v);
    });

    $('spans').innerHTML = PARAMS.map((p) => {
      const mm = C.minMax(rows24, p.pick), s = C.gaugeScale(SCALE[p.key], mm && mm.hi);
      const a = mm ? Math.min(98, C.gaugePct(mm.lo, s)) : 0, b = mm ? C.gaugePct(mm.hi, s) : 0;
      return '<li><span>' + p.name + '</span><b>' + (mm ? C.fmt(mm.lo, p.d) + ' s.d. ' + C.fmt(mm.hi, p.d) : '-') + '</b><i>' +
        (mm ? '<u style="left:' + a.toFixed(1) + '%;width:' + Math.max(2, b - a).toFixed(1) + '%"></u>' : '') + '</i></li>';
    }).join('');
  }

  /** "+0,3 (panah) 1 jam": perubahan terhadap 1 jam sebelumnya. */
  function trend(v, d) {
    if (!C.isNum(v)) return '';
    const t = C.fmtDelta(v, d);
    return t + icon(t[0] === '+' ? 'up' : t[0] === '\u2212' ? 'down' : 'flat') + '<span>1 jam</span>';
  }

  /* ---------- Alat ukur di kartu ---------- */

  const SCALE = { temp: 'temp', hum: 'hum', pres: 'pres', rain: 'rate', lux: 'lux', rssi: 'rssi' };
  const DIAL = { x: 55, y: 48, r: 42 };
  const angle = (pct) => 150 + 2.4 * pct; // busur 240 derajat
  const point = (r, pct) => {
    const a = (angle(pct) * Math.PI) / 180;
    return (DIAL.x + r * Math.cos(a)).toFixed(1) + ' ' + (DIAL.y + r * Math.sin(a)).toFixed(1);
  };
  const arc = (r, a, b) => 'M' + point(r, a) + 'A' + r + ' ' + r + ' 0 ' + (b - a > 75 ? 1 : 0) + ' 1 ' + point(r, b);

  function drawDial(svg, p, v) {
    const s = C.gaugeScale(SCALE[p.key], v), key = s.lo + ':' + s.hi;
    if (svg.dataset.key !== key) { // skala hanya digambar ulang jika rentangnya berubah, supaya jarum bisa bergerak
      svg.dataset.key = key;
      const ticks = C.gaugeTicks(s), draw = (list, r) => list.map((t) => 'M' + point(DIAL.r, t.pct) + 'L' + point(r, t.pct)).join('');
      const bad = p.over ? [C.gaugePct(p.over, s), 100] : p.under ? [0, C.gaugePct(p.under, s)] : null;
      const big = ticks.filter((t) => t.label);
      const end = (t, x) => '<text x="' + x + '" y="90">' + t.label + '</text>';
      svg.innerHTML = '<path class="d-line" d="' + arc(DIAL.r, 0, 100) + '"/>' + (bad ? '<path class="d-bad" d="' + arc(DIAL.r, ...bad) + '"/>' : '') +
        '<path class="d-minor" d="' + draw(ticks.filter((t) => !t.label), DIAL.r - 4) + '"/><path class="d-major" d="' + draw(big, DIAL.r - 7) + '"/>' +
        end(big[0], 17) + end(big[big.length - 1], 93) +
        '<g class="d-hand"><path d="M-8-2 33-.6V.6L-8 2Z"/><circle r="4"/></g>';
    }
    const hand = svg.querySelector('.d-hand');
    hand.style.display = C.isNum(v) ? '' : 'none';
    hand.style.transform = 'translate(' + DIAL.x + 'px,' + DIAL.y + 'px) rotate(' + angle(C.isNum(v) ? C.gaugePct(v, s) : 0).toFixed(1) + 'deg)';
  }

  /* ---------- Panel kanan: notifikasi, kejadian, komponen ---------- */

  const EVENT_ICON = { stale: 'alert', rain: 'rain', loss: 'radio', restart: 'sync', sensor: 'chip', start: 'radio', late: 'upload', reconnect: 'wifi', resume: 'wifi' };
  const PART_ICON = { BMP280: 'temp', DHT22: 'drop', BH1750: 'sun', RAIN: 'rain', RTC: 'clock', LORA: 'radio', WIFI: 'wifi', QUEUE: 'upload', SD: 'card', DB: 'db', PUSH: 'sync' };
  const feedItem = (ic, title, detail, cls, status) => '<li class="' + (cls || '') + '"><i>' + icon(ic) + '</i><b>' + title + '</b>' + (status || '') + '<span>' + detail + '</span></li>';

  function renderEvents(d) {
    const now = Date.now(), L = d && d.latest;
    const none = (t) => '<li class="none">' + t + '</li>';
    const alerts = L ? C.alerts({ rows: d.rows24, latest: L, lastRcv: d.lastRcv, now }) : [];
    $('alertList').innerHTML = alerts.length ? alerts.map((x) => feedItem(EVENT_ICON[x.kind], esc(x.title), esc(x.detail), 'bad')).join('') : none(L ? 'Tidak ada peringatan' : emptyText());
    $('bellCount').hidden = !alerts.length;
    setText('bellCount', String(alerts.length));
    $('bellBtn').setAttribute('aria-label', 'Notifikasi' + (alerts.length ? ', ' + alerts.length + ' peringatan' : ''));
    const acts = L ? C.activities(d.rows24, now) : [], shown = acts.slice(0, 5);
    $('activityList').innerHTML = shown.map((x) => feedItem(EVENT_ICON[x.kind], esc(x.title), '<time>' + (now - x.t < DAY ? C.hhmm(x.t) : C.dayMonth(x.t)) + '</time>' + esc(x.detail))).join('') +
      (acts.length > shown.length ? none((acts.length - shown.length) + ' kejadian lain') : acts.length ? '' : none(L ? 'Tidak ada kejadian' : emptyText()));
  }

  function renderDevices() {
    const d = state.data;
    const err = srcError || state.error;
    const s = C.deviceStatus({ rows: d ? d.rows24 : [], latest: d && d.latest, lastRcv: d && d.lastRcv, now: Date.now(), conn: err && !d ? null : state.conn, error: err });
    for (const [id, u] of [['tx', s.tx], ['rx', s.rx], ['sv', s.server]]) {
      for (const e of document.querySelectorAll('[data-unit=' + id + ']')) { e.className = 'st ' + u.state; e.textContent = u.label; }
      $(id + 'Parts').innerHTML = u.parts.map((p) => feedItem(PART_ICON[p.key], p.name, esc(p.detail), '', '<em class="st ' + p.state + '">' + esc(p.label) + '</em>')).join('');
    }
  }

  /* ---------- Warna tema untuk grafik ---------- */

  function theme() {
    const cs = getComputedStyle(document.documentElement);
    const v = (n) => cs.getPropertyValue(n).trim();
    return { ink: v('--ink'), muted: v('--muted'), line: v('--line'), bg: v('--bg'), panel: v('--panel'), area: v('--area'), dash: v('--dash'), rain: v('--rain'), direct: v('--direct'), late: v('--late'), lost: v('--lost') };
  }

  const FONT = 'Inter, "Segoe UI", Roboto, Arial, sans-serif';
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const charts = {};
  let resizeTimer = null, fontReady = false;
  function chart(id) {
    if (!window.echarts) return null;
    if (!charts[id]) {
      const c = charts[id] = window.echarts.init($(id), null, { renderer: 'canvas' });
      // Posisi kursor disimpan supaya tooltip tetap tampil saat grafik digambar ulang oleh paket baru.
      c.on('showTip', (e) => { c.tipAt = { x: e.x, y: e.y }; });
      c.on('hideTip', () => { c.tipAt = null; });
      let w = $(id).clientWidth;
      new ResizeObserver(() => {
        c.resize();
        if ($(id).clientWidth === w) return;
        w = $(id).clientWidth; // jumlah label jam mengikuti lebar
        clearTimeout(resizeTimer); resizeTimer = setTimeout(renderCharts, 150);
      }).observe($(id));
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

  /* ---------- Grafik ---------- */

  // fontFamily ditulis di tiap axisLabel: ECharts tidak memakai textStyle global saat menghitung ruang label sumbu.
  /** Gambar option pada kotak id; option = fungsi(T) supaya tidak dihitung bila datanya kosong. */
  function draw(id, d, option) {
    if (noChartLib(id) || !fontReady) return;
    const c = chart(id);
    if (!d || !d.buckets.length) { c.clear(); chartMsg(id, emptyText()); return; }
    chartMsg(id, null);
    const T = theme(), tipAt = c.tipAt, o = option(T);
    o.tooltip = { confine: true, backgroundColor: T.bg, borderColor: T.line, padding: [8, 12], textStyle: { color: T.ink, fontSize: 12 }, ...o.tooltip };
    c.setOption({ animation: state.animateChart && !calm, animationDuration: 400, textStyle: { fontFamily: FONT }, ...o }, true);
    if (tipAt) c.dispatchAction({ type: 'showTip', ...tipAt });
  }
  const tipTable = (title, rows) => '<b>' + title + '</b><table class="tip">' + rows.map(([k, v]) => '<tr><td>' + k + '</td><td>' + v + '</td></tr>').join('') + '</table>';
  const withUnit = (v, p) => (C.isNum(v) ? C.fmt(v, p.d) + ' ' + p.unit : '-');

  function renderLine(d) {
    const p = PARAMS.find((x) => x.key === state.param);
    $('lineKey').innerHTML = '<span><i></i>' + p.src + '</span>' + (p.f2 ? '<span><i class="dash"></i>' + p.src2 + '</span>' : '') + '<span class="meta">' + p.unit + '</span>';
    draw('line', d, (T) => {
      const step = C.effectiveBucket(d.w.from, d.w.to, d.w.bucketSec) * 1000;
      const filled = C.fillBuckets(d.buckets, d.w.from, d.w.to, d.w.bucketSec);
      const byTime = new Map(filled.map((b) => [b.t, b]));
      const end = Math.max(d.now, d.latest ? d.latest.t : 0), span = end - d.viewFrom, days = span > 2 * DAY;
      const pt = (f) => filled.map((b) => [b.t + step / 2, C.isNum(b[f]) ? b[f] : null]);
      const line = (f, color, extra) => ({ type: 'line', data: pt(f), showSymbol: false, connectNulls: false, lineStyle: { width: 1.8, color, join: 'round' }, itemStyle: { color }, z: 3, ...extra });
      // Data tunggal di antara dua jeda tidak membentuk garis, jadi digambar sebagai titik.
      const dots = (f, color) => ({
        type: 'scatter', silent: true, symbolSize: 5, itemStyle: { color }, z: 4,
        data: pt(f).filter((q, k, all) => q[1] !== null && (!all[k - 1] || all[k - 1][1] === null) && (!all[k + 1] || all[k + 1][1] === null)),
      });
      const fade = { type: 'linear', x: 0, y: 0, x2: 0, y2: 1, colorStops: [{ offset: 0, color: T.area }, { offset: 1, color: 'transparent' }] };
      const series = [line(p.f, T.ink, { areaStyle: { color: fade, origin: 'start' } }), dots(p.f, T.ink)];
      if (p.f2) series.push(line(p.f2, T.dash, { lineStyle: { width: 1.5, color: T.dash, type: [4, 4] }, z: 2 }), dots(p.f2, T.dash));
      // Skala tidak lebih sempit dari p.span, supaya perubahan kecil tidak terlihat seperti lonjakan.
      const mm = p.span && C.minMax(filled.flatMap((b) => (p.f2 ? [b[p.f], b[p.f2]] : [b[p.f]])), (v) => v);
      const limits = mm ? C.axisRange(mm.lo, mm.hi, p.span, p.tick, p.cap) || (p.cap && mm.hi > 88 ? { max: p.cap } : {}) : {};
      return {
        grid: { left: 4, right: 8, top: 12, bottom: 0, containLabel: true }, series,
        tooltip: {
          trigger: 'axis', axisPointer: { type: 'line', lineStyle: { color: T.muted, width: 1, type: 'solid' } },
          formatter: (ps) => {
            const t = Math.floor(ps[0].axisValue / step) * step, b = byTime.get(t) || {};
            return tipTable(C.dayMonth(t) + ', ' + C.hhmm(t) + '\u2013' + C.hhmm(t + step), [[p.src, withUnit(b[p.f], p)]].concat(p.f2 ? [[p.src2, withUnit(b[p.f2], p)]] : []));
          },
        },
        xAxis: {
          type: 'time', min: d.viewFrom, max: end, minInterval: days ? DAY : span > 3 * HOUR ? HOUR : 5 * MIN,
          axisLine: { show: false }, axisTick: { show: false }, splitLine: { show: false },
          axisLabel: { color: T.muted, fontSize: 12, fontFamily: FONT, margin: 12, hideOverlap: true, formatter: (v) => (days ? C.dayMonth(v) : C.hhmm(v)) },
        },
        yAxis: {
          type: 'value', scale: p.key !== 'lux', splitNumber: 4, ...limits,
          axisLabel: { color: T.muted, fontSize: 12, fontFamily: FONT, margin: 14, formatter: (v) => C.fmt(v, Number.isInteger(v) ? 0 : 1) }, splitLine: { lineStyle: { color: T.line } },
        },
      };
    });
  }

  /** Sumbu dan tooltip bersama untuk diagram batang per 10 menit, per jam, atau per hari. */
  function barOption(id, d, T, slots, series, rows) {
    const day = d.barStep === DAY;
    // Jarak label paling rapat yang masih muat (sekitar 46 px per label), selaras dengan jam WIB.
    const steps = day ? [DAY] : [10 * MIN, 30 * MIN, HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR].filter((s) => s >= d.barStep);
    const every = steps.find((s) => (slots.length * d.barStep) / s <= $(id).clientWidth / 46 - 1) || steps[steps.length - 1];
    return {
      grid: { left: 4, right: 10, top: 10, bottom: 0, containLabel: true }, series,
      tooltip: {
        trigger: 'axis', axisPointer: { type: 'shadow', shadowStyle: { color: T.area } },
        formatter: (ps) => { const s = slots[ps[0].dataIndex]; return tipTable(day ? C.dayMonth(s.t) : C.dayMonth(s.t) + ', ' + C.hhmm(s.t) + '\u2013' + C.hhmm(s.t + d.barStep), rows(s)); },
      },
      xAxis: {
        type: 'category', data: slots.map((s) => s.t), axisLine: { show: false }, axisTick: { show: false },
        axisLabel: { color: T.muted, fontSize: 12, fontFamily: FONT, margin: 10, hideOverlap: true, interval: (i, v) => C.slotStart(Number(v), every) === Number(v), formatter: (v) => (day ? C.dayMonth(Number(v)) : C.hhmm(Number(v))) },
      },
      yAxis: { type: 'value', splitNumber: 3, axisLabel: { color: T.muted, fontSize: 12, fontFamily: FONT, margin: 14, formatter: (v) => C.fmt(v, Number.isInteger(v) ? 0 : 1) }, splitLine: { lineStyle: { color: T.line } } },
    };
  }
  const BAR = { type: 'bar', barWidth: '58%', barMaxWidth: 28 };
  const per = (d) => ({ [DAY]: 'per hari', [HOUR]: 'per jam', [10 * MIN]: 'per 10 menit' }[d ? d.barStep : HOUR]);

  function renderRain(d) {
    const has = d && d.buckets.length;
    const slots = !has ? [] : C.hourlyRain(d.buckets.map((b) => ({ t: b.t, rain: b.rain_today_last })), d.w.from, d.w.to, d.barStep)
      .filter((s) => s.t >= C.slotStart(d.viewFrom, d.barStep));
    const total = slots.reduce((s, x) => s + (x.mm || 0), 0);
    setText('rainTitle', 'Hujan ' + per(d));
    setText('rainTotal', has ? 'Total ' + C.fmt(total, 1) + ' mm' : '');
    draw('rain', d, (T) => {
      const o = barOption('rain', d, T, slots, [{ ...BAR, data: slots.map((s) => s.mm), itemStyle: { color: T.rain, borderRadius: 5 } }], (s) => [['Hujan', C.isNum(s.mm) ? C.fmt(s.mm, 1) + ' mm' : 'Tidak ada data']]);
      if (Math.max(0, ...slots.map((s) => s.mm || 0)) < 1) Object.assign(o.yAxis, { max: 1, interval: 0.5 });
      return o;
    });
    if (has && !total) chartMsg('rain', 'Tidak ada hujan');
  }

  function renderPackets(d) {
    const has = d && d.buckets.length, tot = has ? C.totals(d.buckets) : null, all = tot ? tot.received + tot.lost : 0;
    const parts = [['direct', 'Langsung', tot ? tot.received - tot.late : null], ['late', 'Susulan', tot && tot.late], ['lost', 'Hilang', tot && tot.lost]];
    const count = (n) => (tot ? n.toLocaleString('id-ID') : '-');
    const pct = (n) => (all ? C.fmt((n / all) * 100, 1) + '%' : '-');
    $('shareList').innerHTML = parts.map(([k, name, n]) => '<li><i class="' + k + '"></i>' + name + '<span>' + count(n) + '</span><b>' + pct(n) + '</b></li>').join('');
    setText('radioAvg', tot && C.isNum(tot.rssiAvg) ? 'Rata-rata ' + C.fmt(tot.rssiAvg, 0) + ' dBm' + (C.isNum(tot.snrAvg) ? ', SNR ' + C.fmt(tot.snrAvg, 1) + ' dB' : '') : '');
    draw('donut', d, (T) => ({
      tooltip: { trigger: 'item', formatter: (e) => tipTable(e.name, [[count(e.value) + ' paket', pct(e.value)]]) },
      series: [{
        type: 'pie', radius: ['48%', '92%'], label: { show: false }, emphasis: { scale: false }, minAngle: 5,
        itemStyle: { borderColor: T.panel, borderWidth: 2, borderRadius: 4 },
        data: parts.filter((x) => x[2] > 0).map(([k, name, value]) => ({ name, value, itemStyle: { color: T[k] } })),
      }],
    }));
    setText('packetTitle', 'Paket ' + per(d));
    draw('packets', d, (T) => {
      const slots = C.packetBars(d.buckets, d.viewFrom, d.now, d.barStep);
      return barOption('packets', d, T, slots, parts.map(([k]) => ({ ...BAR, stack: 'p', data: slots.map((s) => s[k]), itemStyle: { color: T[k], borderRadius: 3 } })),
        (s) => parts.map(([k, name]) => [name, count(s[k])]));
    });
  }

  /* ---------- Tabel ---------- */

  function renderTable(d) {
    const tb = $('tbody');
    const rows = d ? d.table.slice(0, TABLE_PAGE) : [];
    const more = d ? d.table.length > TABLE_PAGE : false;
    if (!rows.length) {
      tb.innerHTML = '<tr><td class="empty" colspan="12">' + emptyText() + '</td></tr>';
    } else {
      const n = (v, dg) => C.fmt(v, dg);
      tb.innerHTML = rows.map((r) => '<tr>' +
        '<td>' + C.dayMonth(r.t) + ' ' + C.hhmmss(r.t) + '</td>' +
        '<td class="num">' + (C.isNum(r.seq) ? r.seq : '-') + '</td>' +
        '<td class="num">' + n(r.temp_bme, 1) + '</td><td class="num">' + n(r.temp_dht, 1) + '</td>' +
        '<td class="num">' + n(r.hum_dht, 1) + '</td>' +
        '<td class="num">' + n(r.pressure_hpa, 1) + '</td><td class="num">' + n(r.lux, 0) + '</td>' +
        '<td class="num">' + n(r.rain_today_mm, 2) + '</td><td class="num">' + n(r.rain_rate_mmh, 2) + '</td>' +
        '<td class="num">' + n(r.rssi, 0) + '</td><td class="num">' + n(r.snr, 1) + '</td>' +
        '<td>' + (C.isLate(r) ? 'Susulan ' + C.hhmm(r.rcv) : '') + '</td>' +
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
      setText('recv', stale ? 'Tidak ada data sejak ' + (C.dayKey(d.lastRcv) === C.dayKey(now) ? C.hhmm(d.lastRcv) : C.dayMonth(d.lastRcv)) : 'Diterima ' + C.ago(age));
      setText('nextPkt', nextPacket(d));
      recv.className = 'recv ' + (stale ? 'stale' : 'live');
      if (stale !== state.stale) {
        state.stale = stale;
        renderNow(); renderDevices();
      }
    } else {
      recv.className = 'recv';
      setText('recv', state.status === 'loading' && !srcError ? 'Memuat' : state.status === 'error' || srcError ? 'Tidak tersambung' : 'Belum ada data');
    }
  }

  /* ---------- Tema ---------- */

  function renderThemeBtn() {
    const dark = document.documentElement.getAttribute('data-theme') === 'dark';
    const b = $('themeBtn');
    b.innerHTML = icon(dark ? 'sun' : 'moon');
    b.setAttribute('aria-label', dark ? 'Mode terang' : 'Mode gelap');
    b.title = dark ? 'Mode terang' : 'Mode gelap';
    document.querySelector('meta[name=theme-color]').content = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim(); // warna bar browser di HP
  }
  function toggleTheme() {
    const dark = document.documentElement.getAttribute('data-theme') === 'dark';
    const t = dark ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', t);
    writePref('ws-theme', t);
    renderThemeBtn();
    renderCharts();
  }

  /* ---------- Navigasi dan panel samping ---------- */

  const root = document.documentElement;
  const go = (el, block) => el.scrollIntoView({ behavior: calm ? 'auto' : 'smooth', block });
  const drawer = () => window.matchMedia('(max-width: 900px)').matches; // menu menjadi laci
  const wide = window.matchMedia('(min-width: 1201px)'), beside = () => wide.matches; // panel kanan berada di samping
  /** Di layar sempit panel kanan masuk ke isi halaman, sebelum tabel, supaya status tidak tertinggal di bawah. */
  function placePanel() {
    if (beside()) document.querySelector('.app').append($('panel')); else $('main').insertBefore($('panel'), $('data'));
  }

  function setDrawer(open) {
    root.toggleAttribute('data-drawer', open);
    $('sideBtn').setAttribute('aria-expanded', String(open));
    if (open) $('side').querySelector('a').focus(); else if ($('side').contains(document.activeElement)) $('sideBtn').focus();
  }
  function toggleColumn(name) {
    const off = root.getAttribute('data-' + name) !== 'off';
    if (off) root.setAttribute('data-' + name, 'off'); else root.removeAttribute('data-' + name);
    writePref('ws-' + name, off ? 'off' : 'on');
  }
  /** Tampilkan bagian di panel kanan: buka panelnya bila tertutup, lalu sorot sebentar. */
  function showInPanel(id) {
    const el = $(id);
    if (beside() && root.getAttribute('data-panel') === 'off') toggleColumn('panel');
    if (beside()) $('panel').scrollTo({ top: el.offsetTop - 20, behavior: calm ? 'auto' : 'smooth' }); else go(el, 'start');
    el.classList.remove('hit'); void el.offsetWidth; el.classList.add('hit');
  }

  function setupNav() {
    placePanel();
    wide.addEventListener('change', placePanel);
    const links = [...document.querySelectorAll('.nav-item')];
    const setActive = (id) => links.forEach((a) => {
      const on = a.dataset.target === id;
      a.classList.toggle('active', on);
      if (on) setText('crumb', a.textContent);
    });
    let lock = 0;
    links.forEach((a) => a.addEventListener('click', (e) => {
      e.preventDefault();
      setDrawer(false);
      go(a.dataset.target === 'ringkasan' ? document.body : $(a.dataset.target), 'start');
      history.replaceState(null, '', location.search + '#' + a.dataset.target);
      setActive(a.dataset.target);
      lock = Date.now() + 900;
    }));
    document.querySelectorAll('.nav-unit').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); setDrawer(false); showInPanel(a.hash.slice(1)); }));
    $('bellBtn').addEventListener('click', () => showInPanel('notifikasi'));
    $('panelBtn').addEventListener('click', () => toggleColumn('panel'));
    $('sideBtn').addEventListener('click', () => (drawer() ? setDrawer(!root.hasAttribute('data-drawer')) : toggleColumn('side')));
    $('shade').addEventListener('click', () => setDrawer(false));
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && root.hasAttribute('data-drawer')) setDrawer(false); });

    const ids = links.map((a) => a.dataset.target);
    const onScroll = () => {
      if (Date.now() < lock) return;
      let cur = ids[0];
      for (const id of ids) if ($(id).getBoundingClientRect().top < window.innerHeight * 0.35) cur = id;
      if (window.scrollY < 8) cur = ids[0];
      else if (window.innerHeight + window.scrollY >= root.scrollHeight - 4) cur = ids[ids.length - 1];
      setActive(cur);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    new ResizeObserver(onScroll).observe($('main')); // tinggi halaman berubah setelah data tampil
  }

  /* ---------- Event ---------- */

  function setupEvents() {
    $('rangeSel').addEventListener('change', (e) => {
      state.range = e.target.value;
      state.animateChart = true;
      state.tablePage = 0;
      writePref('ws-range', state.range);
      refresh();
    });
    $('tabs').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      state.param = b.dataset.param;
      writePref('ws-param', state.param);
      for (const x of $('tabs').children) x.setAttribute('aria-pressed', String(x === b));
      state.animateChart = true;
      renderLine(state.data);
      state.animateChart = false;
    });
    $('resetBtn').addEventListener('click', toggleReset);
    $('themeBtn').addEventListener('click', toggleTheme);
    $('csvBtn').addEventListener('click', downloadCsv);
    $('copyBtn').addEventListener('click', copyReadout);
    $('prevPage').addEventListener('click', () => { if (state.tablePage > 0) { state.tablePage--; refresh(); } });
    $('nextPage').addEventListener('click', () => { state.tablePage++; refresh(); });
    $('stateMsg').addEventListener('click', (e) => { if (e.target.closest('[data-act="retry"]')) refresh(); });
    document.addEventListener('visibilitychange', followTab);
    if (document.hidden) followTab();
  }

  /** Hentikan pembaruan setelah tab lama tidak dilihat, dan susul data yang terlewat saat dibuka lagi. */
  function followTab() {
    clearTimeout(state.hideTimer);
    if (document.hidden) {
      if (src && src.pause) state.hideTimer = setTimeout(() => src.pause(), HIDE_MS);
      return;
    }
    if (src && src.resume) src.resume();
    scheduleRefresh();
  }

  /* ---------- Mulai ---------- */

  renderFrame();
  setupEvents();
  setupNav();
  renderAll();
  setInterval(tick, 1000);
  // ECharts menyimpan lebar teks yang pertama diukur, jadi grafik menunggu font (paling lama 1,5 detik).
  const startCharts = () => { if (!fontReady) { fontReady = true; renderCharts(); } };
  if (document.fonts) document.fonts.load('12px Inter').then(startCharts, startCharts); else startCharts();
  setTimeout(startCharts, 1500);
  // Geser jendela waktu dan kejadian walau tidak ada data baru.
  setInterval(() => { if (!document.hidden) scheduleRefresh(); }, 5 * 60 * 1000);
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
