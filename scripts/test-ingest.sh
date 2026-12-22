#!/usr/bin/env bash
# Uji Edge Function ingest dari bash (Linux, macOS, Git Bash).
# Token dibaca dari environment variable, tidak ditulis di file:
#
#   export DEVICE_TOKEN='isi-token-anda'
#   bash scripts/test-ingest.sh
#
# Opsional: INGEST_URL untuk alamat lain (default: proyek Supabase di config.js).
# Semua data uji memakai node_id "TEST" sehingga tidak tampil di dasbor (TX01).
# Hapus data uji di SQL Editor:  delete from public.readings where node_id = 'TEST';
set -u

URL="${INGEST_URL:-https://ftwbhrkoxlhmljtyspjk.supabase.co/functions/v1/clever-worker}"
if [ -z "${DEVICE_TOKEN:-}" ]; then
  echo "DEVICE_TOKEN belum diatur. Jalankan dulu: export DEVICE_TOKEN='token-anda'" >&2
  exit 2
fi

TMP="$(mktemp)"
trap 'rm -f "$TMP"' EXIT
FAILED=0

# kirim <token> <body>  -> mengisi STATUS dan BODY
kirim() {
  STATUS=$(curl -sS -o "$TMP" -w '%{http_code}' --max-time 20 -X POST "$URL" \
    -H 'Content-Type: application/json' -H "x-device-token: $1" --data-binary "$2" 2>/dev/null)
  BODY="$(cat "$TMP" 2>/dev/null)"
}
# nilai angka dari JSON datar, mis. ambil accepted
ambil() { printf '%s' "$BODY" | sed -n "s/.*\"$1\":\([0-9-]*\).*/\1/p" | head -n1; }

periksa() { # periksa <nama> <status-harapan> [kunci=nilai ...]
  local name="$1" want="$2" ok=1; shift 2
  [ "$STATUS" = "$want" ] || ok=0
  for kv in "$@"; do
    [ "$(ambil "${kv%%=*}")" = "${kv#*=}" ] || ok=0
  done
  if [ $ok = 1 ]; then echo "[LULUS] $name"; else echo "[GAGAL] $name"; FAILED=$((FAILED + 1)); fi
  echo "        HTTP $STATUS  $BODY"
}

# waktu WIB beberapa detik lalu, format 2026-12-22T13:05:30+07:00
wib() {
  local s=$(( $(date -u +%s) + 25200 - $1 ))
  { date -u -d "@$s" +%Y-%m-%dT%H:%M:%S 2>/dev/null || date -u -r "$s" +%Y-%m-%dT%H:%M:%S; } | tr -d '\n'
  printf '+07:00'
}
reading() { # reading <seq> <detik-lalu>
  printf '{"node_id":"TEST","seq":%s,"measured_at":"%s","temp_bme":28.4,"hum_bme":78.1,"pressure_hpa":1008.6,"temp_dht":28.9,"hum_dht":75.2,"lux":12034,"dew_point":24.3,"heat_index":32.9,"rain_rate_mmh":0,"rain_today_mm":3.2,"rssi":-92,"snr":7.5}' "$1" "$(wib "$2")"
}

echo "Menguji $URL"
SEQ=$(( (RANDOM * 32768 + RANDOM) % 800000 + 100000 ))
OFF=$(( RANDOM % 2900 + 60 ))
ONE="$(reading $SEQ $OFF)"

kirim "$DEVICE_TOKEN" "$ONE";  periksa "1. Satu data valid diterima" 200 accepted=1
kirim "$DEVICE_TOKEN" "$ONE";  periksa "2. Data yang sama dikirim ulang -> duplikat" 200 accepted=0 duplicates=1
BAD="{\"node_id\":\"TEST\",\"seq\":$((SEQ + 2)),\"measured_at\":\"2026-12-22 13:05:30\",\"temp_bme\":\"panas\"}"
kirim "$DEVICE_TOKEN" "[$(reading $((SEQ + 1)) $((OFF + 45))),$BAD,$(reading $((SEQ + 3)) $((OFF + 90)))]"
periksa "3. Batch 3 data, data tengah rusak -> 2 diterima, 1 ditolak" 200 accepted=2 rejected=1 index=1
kirim "token-salah" "$ONE";    periksa "4. Token salah -> 401" 401
kirim "$DEVICE_TOKEN" '{"node_id":"TEST",'; periksa "5. JSON rusak -> 400" 400
kirim "$DEVICE_TOKEN" "{\"node_id\":\"TEST\",\"seq\":$((SEQ + 4)),\"measured_at\":\"2000-01-01T00:00:00+07:00\"}"
periksa "6. Waktu RTC 2000 (baterai RTC habis) -> ditolak" 200 rejected=1

if [ $FAILED -gt 0 ]; then echo "$FAILED langkah gagal."; exit 1; fi
echo "Semua langkah lulus."
