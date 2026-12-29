#pragma once
// ---- Halaman lokal RX ----
String state() {
  return String(latestIsWeather && txFresh(secondsNow() - heardAt, periodSec)
                    ? "Data terkini | "
                    : "Data belum tersedia atau sudah lama | ") +
         "RX online | TX " +
         (heardAt < 0                                  ? "belum terdeteksi"
          : txFresh(secondsNow() - heardAt, periodSec) ? "online"
                                                       : "tidak terdengar") +
         " | HTTP clever-worker: " + String(statusHTTP) + "\nLoRa: " + (loraOK ? "OK" : "GAGAL") +
         " | SD: " + (sdOK ? "OK" : "GAGAL") +
         " | Wi-Fi: " + (WiFi.status() == WL_CONNECTED ? "Terhubung" : "Offline") +
         "\nIP Wi-Fi: " + WiFi.localIP().toString() + "\nSupabase (TX01): " + lastCloud +
         "\nChecksum/format gagal: " + String(badCRC) + " | Duplikat: " + String(duplicates) +
         " | SD error: " + String(sdErrors) + "\nRAM antrean: " + String(ramCount) + "/" +
         String(RAM_CAP) + " | Terbuang: " + String(ramDropped) +
         "\nCloud diterima: " + String(cloudAccepted) + " | Duplikat: " + String(cloudDuplicates) +
         " | Ditolak: " + String(cloudRejected) + "\nRX terakhir: " +
         (haveSeq ? String((millis() - lastPacketMs) / 1000) + " detik lalu"
                  : String("Belum ada")) +
         "\nPaket valid sesi: " + String((unsigned long)received) +
         " | Hilang: " + String((unsigned long)lost) + " | Loss: " + String(lossPct(), 2) + " %";
}
void redirect() {
  server.sendHeader("Location", "/");
  server.send(303, "text/plain", "");
}
bool dailyName(const String& s) {
  return s.length() == 15 && s[0] == '/' && s.endsWith(".csv") &&
         validStamp(s.substring(1, 11) + "T00:00:00");
}
void page() {
  String h =
      R"HTML(<!doctype html><html lang='id'><meta name='viewport' content='width=device-width,initial-scale=1'><meta charset='utf-8'><style>body{font:16px system-ui;background:#eef4f8;color:#17324a;max-width:700px;margin:25px auto;padding:16px}section{background:white;padding:20px;border-radius:12px;margin:14px 0}input,button{font:inherit;padding:9px;margin:5px 0;max-width:95%;box-sizing:border-box}pre{white-space:pre-wrap}button{background:#14618b;color:white;border:0;border-radius:6px}a{display:block;padding:6px;color:#14618b}</style><h1>Weather Station B R6 | RX</h1><section><h2>Pengukuran terakhir</h2><pre id='latest'>)HTML" +
      esc(latest) + "</pre><pre id='state'>" + esc(state()) +
      R"HTML(</pre><a href='https://akhdan786.github.io/weather-station-lora/'>Dashboard online</a></section><section><h2>Wi-Fi dan Supabase</h2><form action='/save' method='post'>SSID Wi-Fi<br><input name='ssid' maxlength='32' value=')HTML" +
      esc(wifiSSID) +
      "'><br>Password Wi-Fi (kosong = pertahankan)<br><input name='pass' type='password' "
      "maxlength='63'><br><label><input type='checkbox' name='clearpass'> Hapus "
      "password</label><br>Device token Supabase (kosong = pertahankan)<br><input name='token' "
      "type='password' maxlength='128' placeholder='" +
      (deviceToken.length() ? String("Sudah tersimpan") : String("Belum diatur")) +
      "'><br><label><input type='checkbox' name='cleartoken'> Hapus "
      "token</label><br><button>Simpan konfigurasi</button></form></section><section><h2>Unduh CSV "
      "harian</h2>";
  if (sdOK) {
    File root = SD.open("/");
    if (root) {
      for (File f = root.openNextFile(); f; f = root.openNextFile()) {
        String name = f.name();
        if (!name.startsWith("/"))
          name = "/" + name;
        if (!f.isDirectory() && dailyName(name))
          h += "<a href='/download?file=" + name + "'>" + esc(name.substring(1)) + "</a>";
        f.close();
      }
      root.close();
    }
    if (SD.exists(REJECT_PATH))
      h += "<a href='/download?file=/supabase_rejected.csv'>Log data ditolak API</a>";
  } else
    h += "SD belum terdeteksi. Upload langsung tetap aktif melalui antrean RAM; data RAM hilang "
         "jika daya mati.";
  h += "<a href='/status'>Status JSON</a><h3>Penolakan API terakhir</h3><pre>" + esc(lastReject) +
       "</pre>";
  h +=
      R"HTML(</section><script>setInterval(async()=>{try{document.getElementById('latest').textContent=await(await fetch('/data')).text();document.getElementById('state').textContent=await(await fetch('/state')).text()}catch(e){document.getElementById('state').textContent='Koneksi RX putus. Data terakhir belum diperbarui.'}},2000)</script></html>)HTML";
  server.send(200, "text/html; charset=utf-8", h);
}
void connectWiFi() {
  if (wifiSSID.length()) {
    WiFi.begin(wifiSSID.c_str(), wifiPASS.c_str());
    lastReconnect = millis();
  } else
    WiFi.disconnect(false, false);
}
void setupAP() {
  WiFi.mode(WIFI_AP_STA);
  WiFi.setAutoReconnect(true);
  WiFi.softAP("Weather-B-RX", AP_PASS);
  connectWiFi();
  server.on("/status", HTTP_GET, [] {
    server.sendHeader("Cache-Control", "no-store");
    server.send(200, "application/json", statusJSON());
  });
  server.on("/", HTTP_GET, page);
  server.on("/data", HTTP_GET, [] { server.send(200, "text/plain; charset=utf-8", latest); });
  server.on("/state", HTTP_GET, [] { server.send(200, "text/plain; charset=utf-8", state()); });
  server.on("/save", HTTP_POST, [] {
    if (cloudBusy) {
      server.send(409, "text/plain", "Pengiriman sedang berlangsung, coba lagi");
      return;
    }
    String s = server.arg("ssid"), p = server.arg("pass"), k = server.arg("token");
    k.trim();
    if (s.length() > 32 || p.length() > 63 || k.length() > 128) {
      server.send(400, "text/plain", "Konfigurasi tidak valid");
      return;
    }
    if (s != wifiSSID && p.isEmpty())
      wifiPASS = "";
    wifiSSID = s;
    if (server.hasArg("clearpass"))
      wifiPASS = "";
    else if (p.length())
      wifiPASS = p;
    if (server.hasArg("cleartoken"))
      deviceToken = "";
    else if (k.length())
      deviceToken = k;
    prefs.putString("ssid", wifiSSID);
    prefs.putString("pass", wifiPASS);
    prefs.putString("token", deviceToken);
    retryDelay = 0;
    backoff = 10000;
    redirect();
    WiFi.disconnect(false, false);
    connectWiFi();
  });
  server.on("/download", HTTP_GET, [] {
    String name = server.arg("file");
    if (!dailyName(name) && name != REJECT_PATH) {
      server.send(400, "text/plain", "Nama file tidak valid");
      return;
    }
    if (!sdOK) {
      server.send(503, "text/plain", "SD tidak siap");
      return;
    }
    File f = SD.open(name.c_str(), FILE_READ);
    if (!f) {
      server.send(404, "text/plain", "File tidak ada");
      return;
    }
    server.sendHeader("Content-Disposition", "attachment; filename=" + name.substring(1));
    server.streamFile(f, "text/csv");
    f.close();
  });
  server.begin();
  Serial.print("AP RX: ");
  Serial.println(WiFi.softAPIP());
}
