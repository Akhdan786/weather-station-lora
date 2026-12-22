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

  const TABLE_PAGE = 20;
  const RETRY_MS = 30 * 1000;
  const RANGE_TEXT = { today: 'hari ini', '24h': '24 jam terakhir', '7d': '7 hari terakhir' };
  const RIBBON_COLS = 'id,node_id,seq,measured_at,received_at,rain_rate_mmh,temp_bme,hum_bme,pressure_hpa,temp_dht,hum_dht,lux';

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
    $('stationSub').textContent = cfg.NODE_ID + ' \u00b7 LoRa 433 MHz' + (cfg.STATION_LOCATION ? ' \u00b7 ' + cfg.STATION_LOCATION : '');
    $('crumbStation').textContent = cfg.STATION_LOCATION || 'Stasiun';
    $('crumbNode').textContent = cfg.NODE_ID;
    document.title = (DEMO ? '[Simulasi] ' : '') + name;
    if (DEMO) {
      $('simPill').hidden = false;
      const b = $('simBanner');
      b.hidden = false;
      b.innerHTML = '<strong>Data simulasi.</strong> Semua angka di halaman ini dibuat oleh browser, bukan dari stasiun. ' +
        (configEmpty
          ? 'Penyebab: SUPABASE_URL atau SUPABASE_PUBLISHABLE_KEY di config.js kosong.'
          : 'Mode ini dibuka lewat ?demo=1. <a href="' + esc(location.pathname) + '">Tampilkan data asli</a>');
    }
    for (const b of document.querySelectorAll('.seg button')) b.setAttribute('aria-pressed', String(b.dataset.range === state.range));
    for (const b of document.querySelectorAll('.tabs button')) b.setAttribute('aria-selected', String(b.dataset.tab === state.tab));
    renderThemeBtn();
  }

  function renderAll() {
    const d = state.data;
    renderStateMsg();
    renderCards(d);
    renderLine(d);
    renderLora(d);
    renderRain(d);
    renderRibbon(d);
    renderTable(d);
    renderAside(d);
    tick();
  }

  /* ---------- Pesan keadaan ---------- */

  function renderStateMsg() {
    const el = $('stateMsg');
    const d = state.data;
    let cls = '', ic = 'late', title = '', body = '', actions = '';
    const demoLink = DEMO ? '' : '<a href="?demo=1">Buka mode simulasi</a>';
    if (srcError) {
      cls = 'is-error'; ic = 'alert'; title = 'Gagal terhubung';
      body = esc(srcError.message);
      actions = demoLink;
    } else if (state.status === 'loading') {
      title = DEMO ? 'Menyiapkan data simulasi\u2026' : 'Memuat data dari Supabase\u2026';
    } else if (state.status === 'error') {
      cls = 'is-error'; ic = 'alert'; title = 'Gagal terhubung ke Supabase';
      body = esc(state.error.message) + ' Mencoba lagi otomatis tiap 30 detik.';
      actions = '<button type="button" class="linkish" data-act="retry">Coba lagi sekarang</button>' + demoLink;
    } else if (state.status === 'empty') {
      title = 'Belum ada data dari ' + esc(cfg.NODE_ID);
      body = 'Koneksi ke Supabase berhasil, tetapi tabel readings belum berisi data untuk node ini. Halaman akan terisi otomatis setelah paket pertama masuk.';
      actions = demoLink;
    } else if (state.error && d) {
      cls = 'is-error'; ic = 'alert'; title = 'Gagal memperbarui data (' + C.hhmm(state.errorAt) + ')';
      body = esc(state.error.message) + ' Angka di bawah dari pembaruan terakhir.';
      actions = '<button type="button" class="linkish" data-act="retry">Coba lagi sekarang</button>';
    } else if (state.stale && d) {
      cls = 'is-stale'; ic = 'alert'; title = 'Tidak ada data masuk sejak ' + C.hhmm(d.lastRcv);
      body = 'Data terakhir diterima ' + C.dateTime(d.lastRcv) + '. Angka di bawah adalah nilai lama. Gangguan bisa di TX, RX, atau Wi-Fi.';
    }
    if (!title) { el.hidden = true; el.innerHTML = ''; return; }
    el.hidden = false;
    el.className = 'state-msg ' + cls;
    el.innerHTML = icon(ic) + '<div class="msg-body"><span class="msg-title">' + title + '</span>' +
      (body ? '<span>' + body + '</span>' : '') + (actions ? '<span class="msg-actions">' + actions + '</span>' : '') + '</div>';
  }

  /* ---------- Kartu ---------- */

  function valueHtml(v, d, unit) {
    return C.isNum(v) ? C.fmt(v, d) + '<span class="unit">' + unit + '</span>' : '-';
  }
  function deltaHtml(delta, d, unit) {
    if (!C.isNum(delta)) return '';
    const r = Number(delta.toFixed(d));
    const ic = r > 0 ? 'up' : r < 0 ? 'down' : 'flat';
    return '<span title="Selisih terhadap 1 jam lalu">' + C.fmtDelta(delta, d) + ' ' + unit + '</span>' + icon(ic);
  }

  function renderCards(d) {
    const L = d && d.latest;
    const H = d && d.hourAgo;
    const t = C.pickTemp(L), h = C.pickHum(L);
    $('tempVal').innerHTML = valueHtml(t.v, 1, '\u00b0C');
    $('tempSrc').textContent = t.src ? t.src : '';
    $('tempDelta').innerHTML = deltaHtml(C.deltaSame(L, H, C.pickTemp), 1, '\u00b0C');
    $('tempNote').textContent = 'Heat index ' + (L && C.isNum(L.heat_index) ? C.fmt(L.heat_index) + ' \u00b0C' : '-');

    $('humVal').innerHTML = valueHtml(h.v, 1, '%RH');
    $('humSrc').textContent = h.src ? h.src : '';
    $('humDelta').innerHTML = deltaHtml(C.deltaSame(L, H, C.pickHum), 1, '%RH');
    $('humNote').textContent = 'Titik embun ' + (L && C.isNum(L.dew_point) ? C.fmt(L.dew_point) + ' \u00b0C' : '-');

    // rain_today_mm hanya berlaku untuk hari (WIB) paket terakhir
    const sameDay = L && C.dayKey(L.t) === C.dayKey(Date.now());
    $('rainVal').innerHTML = valueHtml(sameDay ? L.rain_today_mm : null, 1, 'mm');
    $('rainNote').textContent = L && !sameDay
      ? 'Belum ada paket hari ini'
      : 'Intensitas ' + (L && C.isNum(L.rain_rate_mmh) ? C.fmt(L.rain_rate_mmh) + ' mm/jam' : '-');

    $('presVal').innerHTML = valueHtml(L && L.pressure_hpa, 1, 'hPa');
    $('presDelta').innerHTML = deltaHtml(L && H && C.isNum(L.pressure_hpa) && C.isNum(H.pressure_hpa) ? L.pressure_hpa - H.pressure_hpa : null, 1, 'hPa');
    $('presNote').textContent = H ? 'Selisih terhadap 1 jam lalu' : (L ? 'Belum ada data 1 jam lalu' : 'BME280');
  }

  /* ---------- Warna tema untuk grafik ---------- */

  function theme() {
    const cs = getComputedStyle(document.documentElement);
    const v = (n) => cs.getPropertyValue(n).trim();
    return { ink: v('--ink'), muted: v('--muted'), line: v('--line'), blue: v('--blue'), panel: v('--panel'),
      surface: v('--surface'), track: v('--track'), late: v('--late'), warn: v('--warn') };
  }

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
    chartMsg(id, 'Grafik tidak dapat ditampilkan: pustaka ECharts gagal dimuat dari CDN. Periksa koneksi internet.');
    return true;
  }
  function emptyText() {
    if (srcError || state.status === 'error') return 'Data tidak tersedia';
    if (state.status === 'loading') return 'Memuat\u2026';
    return 'Belum ada data pada rentang ini';
  }

  /* ---------- Grafik garis ---------- */

  const TABS = {
    temp: { unit: '\u00b0C', d: 1, a: 'temp_bme', b: 'temp_dht', name: 'Suhu' },
    hum: { unit: '%RH', d: 1, a: 'hum_bme', b: 'hum_dht', name: 'Kelembapan' },
    pres: { unit: 'hPa', d: 1, a: 'pressure_hpa', name: 'Tekanan', label: 'BME280' },
    lux: { unit: 'lx', d: 0, a: 'lux', name: 'Cahaya', label: 'BH1750' },
  };

  function renderLine(d) {
    const id = 'lineChart';
    const tab = TABS[state.tab];
    const T = theme();
    const legend = $('lineLegend');
    legend.innerHTML = tab.b
      ? '<span><i></i>BME280</span><span><i class="dash"></i>DHT22</span>'
      : '<span><i></i>' + tab.label + '</span>';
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
      smooth: 0.2, lineStyle: { width: 2, color: T.ink }, itemStyle: { color: T.ink },
      areaStyle: tab.b ? undefined : { color: T.ink, opacity: 0.05 }, z: 3,
    }];
    if (tab.b) {
      series.push({
        name: 'DHT22', type: 'line', data: pt(tab.b), showSymbol: false, connectNulls: false,
        smooth: 0.2, lineStyle: { width: 1.6, color: T.blue, type: [5, 4] }, itemStyle: { color: T.blue }, z: 2,
      });
    }
    c.setOption({
      animation: false,
      textStyle: { fontFamily: 'Inter, system-ui, sans-serif' },
      grid: { left: 8, right: 12, top: 12, bottom: 4, containLabel: true },
      tooltip: {
        trigger: 'axis', backgroundColor: T.surface, borderColor: T.line, textStyle: { color: T.ink, fontSize: 12 },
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
      note = 'Rata-rata selisih BME280 \u2212 DHT22: ' + (C.isNum(md) ? C.fmtDelta(md, 1) + ' ' + tab.unit : '-') + ' (' + RANGE_TEXT[d.range] + ')';
    } else {
      const vals = d.buckets.map((b) => b[tab.a]).filter(C.isNum);
      note = vals.length ? 'Rentang ' + C.fmt(Math.min(...vals), tab.d) + '\u2013' + C.fmt(Math.max(...vals), tab.d) + ' ' + tab.unit + ' (' + RANGE_TEXT[d.range] + ')' : '';
    }
    $('lineNote').textContent = note + (filled.some((b) => !b.n) ? ' \u00b7 Garis terputus = tidak ada data.' : '');
  }

  /* ---------- Kualitas LoRa ---------- */

  function renderLora(d) {
    const el = $('loraList');
    const L = d && d.latest;
    const tot = d ? C.totals(d.buckets) : null;
    const loss = tot && tot.lossPct;
    const lossBad = C.isNum(loss) && loss > C.LOSS_LIMIT_PCT;
    const pct = (v, lo, hi) => Math.max(0, Math.min(100, ((v - lo) / (hi - lo)) * 100));
    const rangeTxt = d ? RANGE_TEXT[d.range] : '';
    const items = [
      ['RSSI terakhir', valueHtml(L && L.rssi, 0, 'dBm'), tot && C.isNum(tot.rssiAvg) ? 'Rata-rata ' + C.fmt(tot.rssiAvg, 0) + ' dBm' : '',
        L && C.isNum(L.rssi) ? '<div class="bar" aria-hidden="true"><b style="width:' + pct(L.rssi, -130, -40) + '%"></b></div>' : ''],
      ['SNR terakhir', valueHtml(L && L.snr, 1, 'dB'), tot && C.isNum(tot.snrAvg) ? 'Rata-rata ' + C.fmt(tot.snrAvg, 1) + ' dB' : '',
        L && C.isNum(L.snr) ? '<div class="bar" aria-hidden="true"><b style="width:' + pct(L.snr, -20, 15) + '%"></b></div>' : ''],
      ['Packet loss', C.isNum(loss) ? '<span class="' + (lossBad ? 'bad' : '') + '">' + C.fmt(loss, 1) + '<span class="unit">%</span></span>' : '-',
        lossBad ? '<span class="bad">Melewati batas 5%</span>' : 'Target maksimal 5%',
        C.isNum(loss) ? '<div class="bar" aria-hidden="true"><b class="' + (lossBad ? 'bad' : '') + '" style="width:' + pct(loss, 0, 10) + '%"></b><s style="left:50%"></s></div>' : ''],
      ['Paket diterima', tot ? tot.received.toLocaleString('id-ID') : '-',
        tot ? tot.lost.toLocaleString('id-ID') + ' hilang \u00b7 ' + tot.restarts + ' restart \u00b7 ' + tot.late.toLocaleString('id-ID') + ' menyusul' : '', ''],
    ];
    el.innerHTML = items.map(([k, v, sub, bar]) =>
      '<div><dt>' + k + (rangeTxt && (k === 'Packet loss' || k === 'Paket diterima') ? ' (' + rangeTxt + ')' : '') + '</dt><dd>' + v +
      (sub ? '<span class="sub">' + sub + '</span>' : '') + bar + '</dd></div>').join('');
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
    $('rainMeta').textContent = 'Total ' + C.fmt(total, 1) + ' mm \u00b7 ' + RANGE_TEXT[d.range];
    chartMsg(id, hours.some((h) => C.isNum(h.mm)) ? null : emptyText());
    const is7d = d.range === '7d';
    c.setOption({
      animation: false,
      textStyle: { fontFamily: 'Inter, system-ui, sans-serif' },
      grid: { left: 8, right: 8, top: 24, bottom: 4, containLabel: true },
      tooltip: {
        trigger: 'axis', axisPointer: { type: 'shadow', shadowStyle: { color: T.line, opacity: 0.5 } },
        backgroundColor: T.surface, borderColor: T.line, textStyle: { color: T.ink, fontSize: 12 },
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
        type: 'bar', data: hours.map((h) => h.mm), itemStyle: { color: T.blue, borderRadius: [3, 3, 0, 0] },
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
      ? (from === hStart ? '24 jam terakhir' : 'Hari ini') + ' \u00b7 ' + pk.received.toLocaleString('id-ID') + ' diterima \u00b7 ' +
        pk.lost.toLocaleString('id-ID') + ' hilang' + (C.isNum(pk.lossPct) ? ' (' + C.fmt(pk.lossPct, 1) + '%)' : '') + ' \u00b7 ' + pk.restarts.length + ' restart'
      : '';
    canvas.setAttribute('aria-label', 'Riwayat paket: ' + $('ribbonMeta').textContent);

    const W = Math.max(200, wrap.clientWidth);
    const labelW = 40, rowH = 7, gap = 3;
    const H = Math.max(1, hours.length) * (rowH + gap) + 4;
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
      g.font = '13px Inter, system-ui, sans-serif';
      g.fillText(d ? 'Belum ada paket pada rentang ini' : emptyText(), labelW, 16);
      return;
    }
    g.font = '11px Inter, system-ui, sans-serif';
    g.textBaseline = 'middle';
    hours.forEach((h, i) => {
      const y = 2 + i * (rowH + gap);
      const hr = new Date(h + 7 * HOUR).getUTCHours();
      if (hr % 3 === 0) { g.fillStyle = T.muted; g.fillText(C.hhmm(h), 0, y + rowH / 2); }
      // jalur abu = waktu yang sudah lewat; paket digambar di atasnya, celah = paket hilang
      const elapsed = Math.min(1, Math.max(0, (now - h) / HOUR));
      g.fillStyle = T.track;
      g.fillRect(labelW, y, plotW * elapsed, rowH);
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
        g.fillStyle = C.isLate(r) ? T.late : T.ink;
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
      html = C.hhmmss(best.t) + ' \u00b7 seq ' + best.seq.toLocaleString('id-ID') + (C.isLate(best) ? ' \u00b7 menyusul, diterima ' + C.hhmm(best.rcv) : '');
    } else {
      html = C.hhmm(t) + ' \u00b7 tidak ada paket';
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
    $('tableMeta').textContent = d ? 'Urut dari yang terbaru \u00b7 ' + RANGE_TEXT[d.range] + ' \u00b7 waktu WIB' : '';
    if (!rows.length) {
      tb.innerHTML = '<tr><td class="empty" colspan="13">' + (d ? 'Belum ada data pada rentang ini' : emptyText()) + '</td></tr>';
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
        '<td>' + (C.isLate(r) ? '<span class="tag" title="Diterima ' + C.dateTime(r.rcv) + '">Menyusul ' + C.hhmm(r.rcv) + '</span>' : '') + '</td>' +
        '</tr>').join('');
    }
    $('prevPage').disabled = !d || state.tablePage === 0;
    $('nextPage').disabled = !d || !more;
    $('pageInfo').textContent = d && rows.length ? 'Halaman ' + (state.tablePage + 1) : '';
    $('csvBtn').disabled = !d || state.status !== 'ready';
    $('csvText').textContent = 'Unduh CSV (' + RANGE_TEXT[state.range] + ')';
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

  /* ---------- Panel kanan ---------- */

  function feedItem(ic, level, title, detail, time) {
    return '<li><span class="fi ' + (level || '') + '">' + icon(ic) + '</span><div><div class="ft ' + (level || '') + '">' + esc(title) +
      '</div><div class="fd">' + esc(detail) + (time ? ' \u00b7 ' + esc(time) : '') + '</div></div></li>';
  }

  function renderAside(d) {
    const now = Date.now();
    const al = $('alertList'), ac = $('activityList'), st = $('statusList'), sl = $('sensorList');
    if (!d) {
      const t = '<li class="empty"><span class="none">' + emptyText() + '</span></li>';
      al.innerHTML = t; ac.innerHTML = t; sl.innerHTML = '';
      st.innerHTML = '<div><dt>Koneksi</dt><dd>' + connText() + '</dd></div>';
      return;
    }
    const rows = d.rows24;
    const alerts = C.alerts({ rows, latest: d.latest, lastRcv: d.lastRcv, now });
    al.innerHTML = alerts.length
      ? alerts.map((a) => feedItem('alert', a.level, a.title, a.detail)).join('')
      : '<li class="empty"><span class="none">Tidak ada peringatan.</span></li>';

    const acts = C.activities(rows);
    const ICON = { restart: 'restart', late: 'late', reconnect: 'wifi', resume: 'radio' };
    const shown = acts.slice(0, 6);
    ac.innerHTML = shown.length
      ? shown.map((a) => feedItem(ICON[a.kind], '', a.title, a.detail, C.ago(now - a.t))).join('') +
        (acts.length > shown.length ? '<li class="empty"><span class="none">dan ' + (acts.length - shown.length) + ' aktivitas lain</span></li>' : '')
      : '<li class="empty"><span class="none">Tidak ada TX restart, data menyusul, atau jeda koneksi.</span></li>';

    const L = d.latest;
    st.innerHTML = [
      ['Node', esc(cfg.NODE_ID)],
      ['Diukur', L ? C.dateTime(L.t) : '-'],
      ['Diterima', d.lastRcv ? C.dateTime(d.lastRcv) : '-'],
      ['Koneksi', connText()],
    ].map(([k, v]) => '<div><dt>' + k + '</dt><dd>' + v + '</dd></div>').join('');

    const ss = C.sensorStatus(rows, L);
    sl.innerHTML = ss.map((s) => {
      const fail = s.ok === false;
      const detail = s.fails
        ? 'Gagal ' + s.fails.toLocaleString('id-ID') + '\u00d7 dari ' + s.total.toLocaleString('id-ID') + ' paket (24 jam), terakhir ' + C.hhmm(s.lastFail)
        : (s.total ? 'Tidak pernah gagal dalam 24 jam' : 'Belum ada paket');
      const none = s.ok === null;
      return '<li><span class="' + (fail ? 'fail' : none ? 'na' : 'ok') + '">' + icon(fail ? 'x' : none ? 'none' : 'check') + '</span>' +
        '<div><div>' + s.key + '</div><div class="sd">' + detail + '</div></div>' +
        '<span class="st ' + (fail ? 'fail' : '') + '">' + (s.ok === null ? '-' : fail ? 'Gagal terbaca' : 'Normal') + '</span></li>';
    }).join('');
  }

  function connText() {
    if (state.conn === 'sim') return 'Simulasi';
    if (state.conn === 'realtime') return 'Realtime';
    if (state.conn === 'polling') return 'Polling tiap 30 detik';
    return '-';
  }

  /* ---------- Detak per detik: "Diterima X lalu" dan deteksi data basi ---------- */

  function tick() {
    const d = state.data;
    const recv = $('recv'), txt = $('recvText');
    const now = Date.now();
    if (d && d.lastRcv) {
      const age = now - d.lastRcv;
      const stale = age > C.STALE_MS;
      txt.textContent = stale ? 'Tidak ada data masuk sejak ' + C.hhmm(d.lastRcv) : 'Diterima ' + C.ago(age);
      recv.className = 'recv ' + (stale ? 'stale' : 'live');
      if (stale !== state.stale) {
        state.stale = stale;
        $('main').classList.toggle('is-stale', stale);
        renderStateMsg();
        renderAside(d);
      }
    } else {
      recv.className = 'recv';
      txt.textContent = state.status === 'loading' ? 'Memuat\u2026' : state.status === 'error' || srcError ? 'Tidak tersambung' : 'Belum ada data';
    }
  }

  /* ---------- Tema ---------- */

  function renderThemeBtn() {
    const dark = document.documentElement.getAttribute('data-theme') === 'dark';
    const b = $('themeBtn');
    b.innerHTML = icon(dark ? 'sun' : 'moon');
    b.setAttribute('aria-label', dark ? 'Aktifkan mode terang' : 'Aktifkan mode gelap');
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
      el.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
      history.replaceState(null, '', location.search + '#' + a.dataset.target);
      setActive(a.dataset.target);
      lock = Date.now() + 900;
      if (el.classList.contains('panel')) {
        el.classList.add('flash');
        setTimeout(() => el.classList.remove('flash'), 1200);
      }
    }));
    const ids = links.map((a) => a.dataset.target);
    const onScroll = () => {
      if (Date.now() < lock) return;
      let cur = ids[0];
      for (const id of ids) {
        const el = document.getElementById(id);
        if (el && el.getBoundingClientRect().top < window.innerHeight * 0.35) cur = id;
      }
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) cur = ids[ids.length - 1];
      setActive(cur);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
  }

  /* ---------- Event ---------- */

  function setupEvents() {
    document.querySelectorAll('.seg button').forEach((b) => b.addEventListener('click', () => {
      if (state.range === b.dataset.range) return;
      state.range = b.dataset.range;
      state.tablePage = 0;
      writePref('ws-range', state.range);
      renderFrame();
      refresh();
    }));
    document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => {
      state.tab = b.dataset.tab;
      renderFrame();
      renderLine(state.data);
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
  // Geser jendela waktu dan aktivitas walau tidak ada data baru.
  setInterval(scheduleRefresh, 5 * 60 * 1000);
  if (src) {
    src.subscribe(
      () => scheduleRefresh(),
      (conn) => { state.conn = conn; if (state.data) renderAside(state.data); }
    );
    refresh();
  }

  // Pegangan untuk pengujian/diagnosis di konsol (tidak mengubah data).
  window.WSApp = { state, renderAll, refresh, scheduleRefresh, src };
})();
