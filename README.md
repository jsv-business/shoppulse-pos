# ShopPulse — Retail POS & Mobile Barcode Scanner

A unified retail shop POS system using **both a laptop and a mobile phone** with **camera barcode scanning**, real-time phone-to-laptop pairing, **PIN login protection**, and built-in SQLite (`node:sqlite`).

## Local Quick Start

```powershell
cd C:\Users\Sundar\.gemini\antigravity\scratch\retail-pos-scanner
npm.cmd install
npm.cmd start
```

Optional local PIN test:
```powershell
$env:SHOP_PIN="1234"; $env:SESSION_SECRET="dev-secret"; npm.cmd start
```

## Cloud Hosting (Permanent HTTPS URL + PIN Login)

This project includes ready-to-deploy configs for **Railway**, **Render**, and **Fly.io** — all using `Dockerfile` (`node:24-slim`), `/api/health`, a persistent `/data` volume for `retail.db`, and mandatory `SHOP_PIN` protection.

> **Important:** `certs/`, `data/`, and `.env` are excluded via `.gitignore` and `.dockerignore` so private TLS keys and local shop data are never leaked to Git.

### Environment Variables (Set on Your Host)

| Variable | Example | Purpose |
| :--- | :--- | :--- |
| `SHOP_PIN` | `4829` | **Required.** PIN to unlock both Laptop POS & Mobile Scanner (7-day HttpOnly cookie, rate-limited) |
| `SESSION_SECRET` | *(32+ random chars)* | Keeps logins valid across restarts |
| `SHOP_NAME` | `My Retail Shop` | Shown on receipts and PIN screen |
| `DB_PATH` | `/data/retail.db` | SQLite path on persistent volume |
| `NODE_ENV` | `production` | Disables local `certs/` HTTPS (cloud host provides trusted HTTPS) |

### Option A: Railway (Simplest)
1. Push this folder to a **private GitHub repo**.
2. In [Railway](https://railway.app/), click **New Project → Deploy from GitHub repo** (it automatically detects `railway.json` and `Dockerfile`).
3. Click your service → **Volumes → Add Volume** mounted at **`/data`**.
4. Under **Variables**, add `SHOP_PIN`, `SESSION_SECRET`, `SHOP_NAME`, and `DB_PATH=/data/retail.db`.
5. Under **Settings → Networking**, click **Generate Domain** to get your permanent `https://...up.railway.app` URL.

### Option B: Render (Blueprint)
1. Push this folder to a **private GitHub repo**.
2. In [Render](https://render.com/), click **New → Blueprint** and select the repo (`render.yaml` automatically configures the Docker service, 1GB `/data` disk, health check, and `SESSION_SECRET`).
3. Enter your **`SHOP_PIN`** when prompted.
4. Open the generated `https://...onrender.com` URL and unlock with your PIN.

### Option C: Fly.io (`bom` Mumbai Region)
```powershell
cd C:\Users\Sundar\.gemini\antigravity\scratch\retail-pos-scanner
fly auth login
fly launch --no-deploy          # choose/confirm unique app name in fly.toml
fly volumes create shoppulse_data --region bom --size 1
fly secrets set SHOP_PIN=4829 SESSION_SECRET=(openssl rand -hex 24) SHOP_NAME="My Shop"
fly deploy
```

## Backups & Data Location
- Local SQLite database: `data/retail.db` (plus `-wal` / `-shm` while running).
- Cloud SQLite database: `/data/retail.db` on the persistent volume.
- **One-click backup:** Go to **Reports → Download DB Backup** inside the app to download a checkpointed single-file `.db` backup anytime.
- **CSV exports:** Available under **Products & Stock** and **Sales History**.

## Local HTTPS Setup (LAN Wi-Fi Only)
For local shop Wi-Fi testing without a cloud host, `server.js` automatically uses `certs/cert.pem` and `certs/key.pem` when `NODE_ENV` is not `production`.

If your Wi-Fi IP changes, update `IP.2` in `certs/openssl.cnf` and regenerate:

```powershell
& "C:\Program Files\Git\usr\bin\openssl.exe" req -x509 -nodes -days 365 -newkey rsa:2048 -keyout certs/key.pem -out certs/cert.pem -config certs/openssl.cnf
npm.cmd start
```

Or use the quick Cloudflare HTTPS tunnel script:
```powershell
powershell -ExecutionPolicy Bypass -File .\start-tunnel.ps1
```
