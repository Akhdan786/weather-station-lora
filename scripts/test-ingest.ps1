# Uji Edge Function ingest dari PowerShell (Windows PowerShell 5.1 atau PowerShell 7).
# Token dibaca dari environment variable, tidak ditulis di file:
#
#   $env:DEVICE_TOKEN = 'isi-token-anda'
#   powershell -ExecutionPolicy Bypass -File .\scripts\test-ingest.ps1
#
# Opsional: $env:INGEST_URL untuk alamat lain (default: proyek Supabase di config.js).
# Semua data uji memakai node_id "TEST" sehingga tidak tampil di dasbor (TX01).
# Hapus data uji di SQL Editor:  delete from public.readings where node_id = 'TEST';

$ErrorActionPreference = 'Stop'
$Url = if ($env:INGEST_URL) { $env:INGEST_URL } else { 'https://ftwbhrkoxlhmljtyspjk.supabase.co/functions/v1/clever-worker' }
$Token = $env:DEVICE_TOKEN
if (-not $Token) {
  Write-Host 'DEVICE_TOKEN belum diatur. Jalankan dulu:  $env:DEVICE_TOKEN = ''token-anda''' -ForegroundColor Yellow
  exit 2
}

function Invoke-Ingest([string]$Body, [string]$Tok) {
  $headers = @{ 'x-device-token' = $Tok }
  try {
    $r = Invoke-WebRequest -Uri $Url -Method Post -Headers $headers -ContentType 'application/json' `
      -Body ([Text.Encoding]::UTF8.GetBytes($Body)) -UseBasicParsing -TimeoutSec 20
    return @{ Status = [int]$r.StatusCode; Body = [string]$r.Content }
  } catch {
    $resp = $_.Exception.Response
    if ($null -eq $resp) { return @{ Status = 0; Body = $_.Exception.Message } }
    $text = ''
    try { $sr = New-Object IO.StreamReader($resp.GetResponseStream()); $text = $sr.ReadToEnd() } catch { }
    if (-not $text -and $_.ErrorDetails) { $text = $_.ErrorDetails.Message }
    return @{ Status = [int]$resp.StatusCode; Body = $text }
  }
}

# Waktu WIB (+07:00) beberapa detik lalu, unik per data
function Get-Wib([int]$SecondsAgo) {
  return [DateTime]::UtcNow.AddHours(7).AddSeconds(-$SecondsAgo).ToString('yyyy-MM-ddTHH:mm:ss', [Globalization.CultureInfo]::InvariantCulture) + '+07:00'
}
function New-Reading([int]$Seq, [int]$SecondsAgo) {
  return ('{{"node_id":"TEST","seq":{0},"measured_at":"{1}","temp_bme":28.4,"hum_bme":78.1,"pressure_hpa":1008.6,' +
    '"temp_dht":28.9,"hum_dht":75.2,"lux":12034,"dew_point":24.3,"heat_index":32.9,"rain_rate_mmh":0,' +
    '"rain_today_mm":3.2,"rssi":-92,"snr":7.5}}') -f $Seq, (Get-Wib $SecondsAgo)
}

$script:Failed = 0
function Test-Step([string]$Name, $Res, [int]$Status, [scriptblock]$Check) {
  $ok = ($Res.Status -eq $Status)
  if ($ok -and $Check) {
    try { $j = $Res.Body | ConvertFrom-Json; $ok = [bool](& $Check $j) } catch { $ok = $false }
  }
  if ($ok) { Write-Host ('[LULUS] ' + $Name) -ForegroundColor Green }
  else { Write-Host ('[GAGAL] ' + $Name) -ForegroundColor Red; $script:Failed++ }
  Write-Host ('        HTTP ' + $Res.Status + '  ' + $Res.Body)
}

Write-Host ('Menguji ' + $Url)
$seq = Get-Random -Minimum 100000 -Maximum 900000
$off = Get-Random -Minimum 60 -Maximum 3000
$one = New-Reading $seq $off

Test-Step '1. Satu data valid diterima' (Invoke-Ingest $one $Token) 200 { param($j) $j.accepted -eq 1 }
Test-Step '2. Data yang sama dikirim ulang -> duplikat' (Invoke-Ingest $one $Token) 200 { param($j) $j.duplicates -eq 1 -and $j.accepted -eq 0 }

$bad = ('{{"node_id":"TEST","seq":{0},"measured_at":"2026-12-22 13:05:30","temp_bme":"panas"}}' -f ($seq + 2))
$batch = '[' + (New-Reading ($seq + 1) ($off + 45)) + ',' + $bad + ',' + (New-Reading ($seq + 3) ($off + 90)) + ']'
Test-Step '3. Batch 3 data, data tengah rusak -> 2 diterima, 1 ditolak' (Invoke-Ingest $batch $Token) 200 {
  param($j) $j.accepted -eq 2 -and $j.rejected -eq 1 -and $j.rejected_items[0].index -eq 1
}
Test-Step '4. Token salah -> 401' (Invoke-Ingest $one 'token-salah') 401 $null
Test-Step '5. JSON rusak -> 400' (Invoke-Ingest '{"node_id":"TEST",' $Token) 400 $null
$old = ('{{"node_id":"TEST","seq":{0},"measured_at":"2000-01-01T00:00:00+07:00"}}' -f ($seq + 4))
Test-Step '6. Waktu RTC 2000 (baterai RTC habis) -> ditolak' (Invoke-Ingest $old $Token) 200 { param($j) $j.rejected -eq 1 }

if ($script:Failed -gt 0) { Write-Host ("$($script:Failed) langkah gagal.") -ForegroundColor Red; exit 1 }
Write-Host 'Semua langkah lulus.' -ForegroundColor Green
exit 0
