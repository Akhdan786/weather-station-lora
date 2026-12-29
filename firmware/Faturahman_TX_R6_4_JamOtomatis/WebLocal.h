#pragma once
#include "Private.h"
// ---- Halaman pengaturan TX ----
String esc(const String& s) {
  String r = s;
  r.replace("&", "&amp;");
  r.replace("<", "&lt;");
  r.replace(">", "&gt;");
  r.replace("\"", "&quot;");
  return r;
}
void page() {
  String h =
      R"HTML(<!doctype html><html lang='id'><meta name='viewport' content='width=device-width,initial-scale=1'><meta charset='utf-8'><style>body{font:16px system-ui;background:#eef4f8;color:#17324a;max-width:650px;margin:25px auto;padding:16px}section{background:white;padding:20px;border-radius:12px;margin:14px 0}input,button{font:inherit;padding:9px;margin:5px 0;max-width:95%;box-sizing:border-box}pre{white-space:pre-wrap}button{background:#14618b;color:white;border:0;border-radius:6px}</style><h1>Weather Station B | TX R6.4</h1><section><h2>Konfigurasi</h2><form method='post' action='/save'>Interval kirim (10-60 detik)<br><input name='interval' type='number' min='10' max='60' required value=')HTML";
  h += String(intervalSec) +
       "'><br>Kalibrasi rain gauge (mm/tip)<br><input name='factor' type='number' min='0.001' "
       "max='10' step='0.001' required value='" +
       String(factor, 3) + "'><br>Mode pulsa<br><select name='edge'><option value='fall'" +
       String(rainChange ? "" : " selected") + ">FALLING (1 pulsa)</option><option value='change'" +
       String(rainChange ? " selected" : "") +
       ">CHANGE (dua tepi)</option></select><br><button>Simpan</button></form><form "
       "method='post' action='/rtc'>Waktu RTC (WIB)<br><input id='rtcTime' name='time' "
       "type='datetime-local' step='1' required";
  if (rtcTimeOK)
    h += " value='" + stamp(cachedNow) + "'";
  h +=
      R"HTML(><br><button type="button" onclick="document.getElementById('rtcTime').value=new Date(Date.now()+7*3600000).toISOString().slice(0,19)">Isi waktu HP (WIB)</button> <button>Atur waktu RTC</button></form></section><section><h2>Reset tip hujan</h2>
<p>Menghapus tip hari ini, hujan harian, riwayat 60 menit dan tip tanpa waktu di TX. Kalibrasi, jam, SD RX dan dashboard tetap.</p>
<form action="/reset-rain" method="post" onsubmit="return confirm('Hapus hitungan hujan TX?')">
<label><input required type="checkbox" name="confirm" value="reset"> Saya ingin menghapus hitungan TX</label><br>
<button style="background:#a32f23">Reset tip hujan</button></form></section>
<section><h2>Data terbaru</h2><pre id='latest'>)HTML" +
      esc(latest) +
      R"HTML(</pre><p id='status'></p></section><script>setInterval(async()=>{try{document.getElementById('latest').textContent=await(await fetch('/data')).text();}catch(e){}},2000)</script></html>)HTML";
  server.send(200, "text/html; charset=utf-8", h);
}
void redirect() {
  server.sendHeader("Location", "/");
  server.send(303, "text/plain", "");
}
void setupAP() {
  WiFi.mode(WIFI_AP);
  WiFi.softAP("Weather-B-TX", AP_PASS);
  server.on("/", HTTP_GET, page);
  server.on("/data", HTTP_GET, [] { server.send(200, "text/plain; charset=utf-8", latest); });
  server.on("/reset-rain", HTTP_POST, [] {
    if (server.arg("confirm") != "reset") {
      server.send(400, "text/plain", "Reset belum dikonfirmasi");
      return;
    }
    if (!resetRain()) {
      server.send(500, "text/plain", "Gagal menyimpan reset. Hitungan dipertahankan.");
      return;
    }
    showWeather(cachedNow);
    redirect();
  });
  server.on("/save", HTTP_POST, [] {
    long i = server.arg("interval").toInt();
    float f = server.arg("factor").toFloat();
    if (i < 10 || i > 60 || !isfinite(f) || f < 0.001f || f > 10) {
      server.send(400, "text/plain", "Interval atau kalibrasi tidak valid");
      return;
    }
    if (rtcTimeOK)
      collectRain(cachedNow);
    intervalSec = i;
    factor = f;
    bool edge = server.arg("edge") == "change";
    if (edge != rainChange) {
      rainChange = edge;
      setRainEdge();
    }
    prefs.putBool("edge", rainChange);
    prefs.putUInt("kirim", intervalSec);
    prefs.putFloat("factor", factor);
    saveRain();
    redirect();
  });
  server.on("/rtc", HTTP_POST, [] {
    if (!rtcOK) {
      server.send(503, "text/plain", "RTC tidak terdeteksi");
      return;
    }
    String s = server.arg("time");
    int y = 0, m = 0, d = 0, h = 0, mi = 0, se = 0;
    int n = sscanf(s.c_str(), "%d-%d-%dT%d:%d:%d", &y, &m, &d, &h, &mi, &se);
    if (n < 5 || y < 2026 || y > 2099 || m < 1 || m > 12 || d < 1 || d > 31 || h < 0 || h > 23 ||
        mi < 0 || mi > 59 || se < 0 || se > 59) {
      server.send(400, "text/plain", "Waktu tidak valid");
      return;
    }
    DateTime t(y, m, d, h, mi, se);
    if (!t.isValid()) {
      server.send(400, "text/plain", "Tanggal tidak valid");
      return;
    }
    if (rtcTimeOK)
      collectRain(cachedNow);
    bool moved = !rtcTimeOK || labs((long)(t.unixtime() - cachedNow.unixtime())) > 60;
    rtc.adjust(t);
    cachedNow = rtc.now();
    rtcTimeOK = goodClock(cachedNow) && !rtc.lostPower() &&
                labs((long)(cachedNow.unixtime() - t.unixtime())) <= 2;
    if (!rtcTimeOK) {
      server.send(503, "text/plain", "RTC gagal diatur");
      return;
    }
    if (moved)
      clearHour();
    collectRain(t);  // Tidak mengarang tanggal untuk tip sebelum RTC valid.
    if (unassignedTips)
      Serial.printf("[RTC] %lu tip tanpa tanggal tidak dimasukkan ke total harian\n",
                    (unsigned long)unassignedTips);
    saveRain();
    redirect();
  });
  server.begin();
  Serial.print("AP TX: ");
  Serial.println(WiFi.softAPIP());
}
