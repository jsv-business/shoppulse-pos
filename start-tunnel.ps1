# Starts Cloudflare Quick Tunnel pointing to your local ShopPulse HTTPS server
# Gives you a globally trusted https://...trycloudflare.com URL (no phone cert warnings!)

$ErrorActionPreference = "Stop"

# Ensure local ShopPulse server is listening on port 3000
$listening = Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue
if (-not $listening) {
    Write-Host "Starting ShopPulse server on port 3000..." -ForegroundColor Cyan
    Start-Process -FilePath "node" -ArgumentList "server.js" -WorkingDirectory $PSScriptRoot -WindowStyle Minimized
    Start-Sleep -Seconds 2
}

$cf = Get-Command cloudflared -ErrorAction SilentlyContinue
$cfPath = if ($cf) { $cf.Source } else {
    @(
        "C:\Program Files (x86)\cloudflared\cloudflared.exe",
        "C:\Program Files\cloudflared\cloudflared.exe"
    ) | Where-Object { Test-Path $_ } | Select-Object -First 1
}

if (-not $cfPath) {
    Write-Error "cloudflared not found. Install with: winget install --id Cloudflare.cloudflared"
}

$certFile = Join-Path $PSScriptRoot "certs\cert.pem"
$keyFile = Join-Path $PSScriptRoot "certs\key.pem"
$hasCerts = (Test-Path $certFile) -and (Test-Path $keyFile)

Write-Host "`nStarting Cloudflare HTTPS tunnel..." -ForegroundColor Green
Write-Host "Copy the https://...trycloudflare.com link printed below and open it on your laptop." -ForegroundColor Yellow
Write-Host "Then click 'Pair Mobile' so your phone scans the trusted HTTPS QR code!`n" -ForegroundColor Yellow

if ($hasCerts) {
    Write-Host "Local TLS certs detected -> tunneling https://localhost:3000" -ForegroundColor Cyan
    & $cfPath tunnel --url https://localhost:3000 --no-tls-verify
} else {
    Write-Host "No local certs detected -> tunneling http://localhost:3000" -ForegroundColor Cyan
    & $cfPath tunnel --url http://localhost:3000
}
