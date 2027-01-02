const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { URL } = require('node:url');
const store = require('./db');

let QRCode = null;
try {
  QRCode = require('qrcode');
} catch {
  // Optional fallback if qrcode package wasn't installed yet
}

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');
const IS_PROD = process.env.NODE_ENV === 'production';
const SHOP_PIN = String(process.env.SHOP_PIN || '').trim();
const SHOP_NAME = String(process.env.SHOP_NAME || 'ShopPulse Retail Store').trim();
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const AUTH_COOKIE_NAME = 'sp_auth';
const AUTH_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

// Simple in-memory rate limit for PIN login attempts (per IP)
const loginAttempts = new Map();

function hashText(val) {
  return crypto.createHash('sha256').update(String(val)).digest();
}

function pinMatches(inputPin) {
  if (!SHOP_PIN) return true;
  const a = hashText(inputPin || '');
  const b = hashText(SHOP_PIN);
  return crypto.timingSafeEqual(a, b);
}

function signToken(payloadStr) {
  return crypto.createHmac('sha256', SESSION_SECRET).update(payloadStr).digest('base64url');
}

function createAuthToken() {
  const exp = Date.now() + AUTH_TTL_MS;
  const payload = `${exp}.${hashText(SHOP_PIN).toString('hex').slice(0, 12)}`;
  const sig = signToken(payload);
  return `${payload}.${sig}`;
}

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of String(cookieHeader).split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    out[k] = decodeURIComponent(v);
  }
  return out;
}

function isRequestAuthenticated(req) {
  if (!SHOP_PIN) return true;
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[AUTH_COOKIE_NAME];
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const [expStr, pinDigest, sig] = parts;
  const payload = `${expStr}.${pinDigest}`;
  const expectedSig = signToken(payload);
  if (sig.length !== expectedSig.length) return false;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expectedSig))) return false;
  if (Number(expStr) < Date.now()) return false;
  // Invalidate old tokens if SHOP_PIN env var was changed
  return pinDigest === hashText(SHOP_PIN).toString('hex').slice(0, 12);
}

function getClientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (fwd) return String(fwd).split(',')[0].trim();
  return req.socket.remoteAddress || 'unknown';
}

function checkRateLimit(ip) {
  const now = Date.now();
  const entry = loginAttempts.get(ip) || { count: 0, resetAt: now + 60_000 };
  if (now > entry.resetAt) {
    entry.count = 0;
    entry.resetAt = now + 60_000;
  }
  if (entry.count >= 8) {
    return { allowed: false, retrySec: Math.ceil((entry.resetAt - now) / 1000) };
  }
  entry.count += 1;
  loginAttempts.set(ip, entry);
  return { allowed: true };
}

function isHttpsRequest(req) {
  if (req.socket.encrypted) return true;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  return proto === 'https';
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
};

// In-memory SSE clients per pairing session code
// Map<code, { laptopClients: Set<res>, mobileClients: Map<clientId, { res, deviceName, connectedAt }> }>
const sessionHub = new Map();

function getHub(code) {
  const clean = String(code || '').trim().toUpperCase();
  if (!sessionHub.has(clean)) {
    sessionHub.set(clean, {
      laptopClients: new Set(),
      mobileClients: new Map(),
      recentScanDevices: new Map(),
      events: [],
      seq: 0,
    });
  }
  return sessionHub.get(clean);
}

function pushHubEvent(code, type, payload) {
  const hub = getHub(code);
  hub.seq += 1;
  const entry = { seq: hub.seq, type, data: payload };
  hub.events.push(entry);
  if (hub.events.length > 100) hub.events.shift();
  return entry;
}

function getMobileList(hub) {
  const list = Array.from(hub.mobileClients.entries()).map(([id, c]) => ({
    id,
    deviceName: c.deviceName,
    connectedAt: c.connectedAt,
    lastSeen: c.lastSeen || c.connectedAt,
  }));
  // Include phones that posted a scan within the last 90s (survives Cloudflare SSE reconnects)
  const cutoff = Date.now() - 90000;
  for (const [deviceName, tsMs] of hub.recentScanDevices.entries()) {
    if (tsMs < cutoff) {
      hub.recentScanDevices.delete(deviceName);
      continue;
    }
    if (!list.some((m) => m.deviceName === deviceName)) {
      list.push({
        id: `recent-${deviceName}`,
        deviceName,
        connectedAt: new Date(tsMs).toISOString(),
        lastSeen: new Date(tsMs).toISOString(),
      });
    }
  }
  return list;
}

function sendSSE(res, event, data) {
  try {
    res.write(`event: ${event}\n`);
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  } catch {
    // Ignore broken pipe; cleanup happens on close
  }
}

function broadcastSession(code, event, data) {
  const hub = sessionHub.get(String(code || '').trim().toUpperCase());
  if (!hub) return;
  for (const res of hub.laptopClients) {
    sendSSE(res, event, data);
  }
  for (const client of hub.mobileClients.values()) {
    sendSSE(client.res, event, data);
  }
}

function broadcastStatus(code) {
  const clean = String(code || '').trim().toUpperCase();
  const hub = getHub(clean);
  const mobiles = Array.from(hub.mobileClients.entries()).map(([id, c]) => ({
    id,
    deviceName: c.deviceName,
    connectedAt: c.connectedAt,
  }));
  broadcastSession(clean, 'status', {
    code: clean,
    laptopCount: hub.laptopClients.size,
    mobileCount: mobiles.length,
    mobiles,
  });
}

function getLanAddresses() {
  const nets = os.networkInterfaces();
  const results = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        results.push({ name, address: net.address });
      }
    }
  }
  return results;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 2 * 1024 * 1024) {
        req.destroy();
        reject(Object.assign(new Error('Payload too large'), { status: 413 }));
      }
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error('Invalid JSON body'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function json(res, status, payload) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(payload));
}

function serveFile(res, filePath) {
  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const headers = { 'Content-Type': contentType };
    if (ext === '.html' || path.basename(filePath) === 'sw.js') {
      headers['Cache-Control'] = 'no-cache';
    } else if (filePath.includes(`${path.sep}node_modules${path.sep}`)) {
      headers['Cache-Control'] = 'public, max-age=86400';
    }
    res.writeHead(200, headers);
    res.end(content);
  });
}

function makeCsv(rows, headers) {
  const esc = (v) => {
    const s = String(v ?? '');
    if (s.includes(',') || s.includes('"') || s.includes('\n')) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  };
  return [headers.join(','), ...rows.map((r) => headers.map((h) => esc(r[h])).join(','))].join('\n');
}

// Keep-alive heartbeat for SSE connections
setInterval(() => {
  for (const hub of sessionHub.values()) {
    for (const res of hub.laptopClients) {
      try { res.write(': ping\n\n'); } catch {}
    }
    for (const c of hub.mobileClients.values()) {
      try { c.res.write(': ping\n\n'); } catch {}
    }
  }
}, 20000).unref();

async function handleRequest(req, res) {
  const proto = req.socket.encrypted ? 'https' : 'http';
  const reqUrl = new URL(req.url, `${proto}://${req.headers.host || 'localhost'}`);
  const pathname = reqUrl.pathname;
  const method = req.method;

  try {
    // ---- Health check (for Railway / Render / Fly.io) ----
    if (pathname === '/api/health' && method === 'GET') {
      return json(res, 200, {
        ok: true,
        uptime: Math.floor(process.uptime()),
        authRequired: Boolean(SHOP_PIN),
      });
    }

    // ---- PIN Authentication ----
    if (pathname === '/api/auth/status' && method === 'GET') {
      return json(res, 200, {
        authRequired: Boolean(SHOP_PIN),
        authenticated: isRequestAuthenticated(req),
        shopName: SHOP_NAME,
      });
    }

    if (pathname === '/api/auth/login' && method === 'POST') {
      if (!SHOP_PIN) {
        return json(res, 200, { ok: true, authRequired: false, authenticated: true });
      }
      const ip = getClientIp(req);
      const limit = checkRateLimit(ip);
      if (!limit.allowed) {
        return json(res, 429, { error: `Too many attempts. Try again in ${limit.retrySec}s.` });
      }
      const body = await readJsonBody(req);
      if (!pinMatches(String(body.pin || '').trim())) {
        return json(res, 401, { error: 'Incorrect PIN' });
      }
      loginAttempts.delete(ip);
      const token = createAuthToken();
      const secureFlag = isHttpsRequest(req) ? '; Secure' : '';
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'Set-Cookie': `${AUTH_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(AUTH_TTL_MS / 1000)}${secureFlag}`,
      });
      res.end(JSON.stringify({ ok: true, authenticated: true, shopName: SHOP_NAME }));
      return;
    }

    if (pathname === '/api/auth/logout' && method === 'POST') {
      const secureFlag = isHttpsRequest(req) ? '; Secure' : '';
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'Set-Cookie': `${AUTH_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureFlag}`,
      });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    // Require valid PIN session cookie for all other /api/* endpoints when SHOP_PIN is set
    if (pathname.startsWith('/api/') && !isRequestAuthenticated(req)) {
      return json(res, 401, { error: 'PIN login required', authRequired: true });
    }

    // ---- One-click SQLite database backup ----
    if (pathname === '/api/admin/backup' && method === 'GET') {
      store.checkpointDb();
      const dateStr = new Date().toISOString().slice(0, 10);
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': `attachment; filename="shoppulse-backup-${dateStr}.db"`,
        'Cache-Control': 'no-store',
      });
      fs.createReadStream(store.DB_PATH).pipe(res);
      return;
    }

    // ---- Server info & QR helper ----
    if (pathname === '/api/info' && method === 'GET') {
      const lans = getLanAddresses();
      return json(res, 200, {
        protocol: isHttpsRequest(req) ? 'https' : proto,
        port: PORT,
        lanAddresses: lans,
        primaryLanIp: lans[0]?.address || null,
        hasQrLib: Boolean(QRCode),
        hasHtml5Qr: fs.existsSync(path.join(__dirname, 'node_modules', 'html5-qrcode', 'html5-qrcode.min.js')),
        dbPath: store.DB_PATH,
        shopName: SHOP_NAME,
        authRequired: Boolean(SHOP_PIN),
      });
    }

    if (pathname === '/api/qr' && method === 'GET') {
      const text = reqUrl.searchParams.get('text') || '';
      if (!text) return json(res, 400, { error: 'text query param required' });
      if (!QRCode) {
        return json(res, 501, { error: 'qrcode package not installed' });
      }
      const svg = await QRCode.toString(text, {
        type: 'svg',
        margin: 1,
        width: 240,
        color: { dark: '#0f172a', light: '#ffffff' },
      });
      res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store' });
      res.end(svg);
      return;
    }

    // ---- Products ----
    if (pathname === '/api/products' && method === 'GET') {
      const q = reqUrl.searchParams.get('q') || '';
      const category = reqUrl.searchParams.get('category') || '';
      const brand = reqUrl.searchParams.get('brand') || '';
      const subcategory = reqUrl.searchParams.get('subcategory') || '';
      const lowStock = reqUrl.searchParams.get('lowStock') === 'true';
      return json(res, 200, {
        products: store.listProducts({ q, category, brand, subcategory, lowStock }),
        categories: store.listCategories(),
        brands: store.listBrands(),
        subcategories: store.listSubcategories(),
      });
    }

    if (pathname === '/api/products/export.csv' && method === 'GET') {
      const products = store.listProducts();
      const csv = makeCsv(products, ['barcode', 'name', 'sku', 'category', 'brand', 'subcategory', 'unit', 'cost_price', 'sell_price', 'tax_rate', 'stock_qty', 'reorder_level']);
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="products-catalog.csv"',
      });
      res.end(csv);
      return;
    }

    if (pathname === '/api/products/template.csv' && method === 'GET') {
      const sample = [
        { barcode: '8901000000011', name: 'Ideal Cone Butterscotch', sku: 'IDL-CON-01', category: 'Ice Cream', brand: 'Ideal', subcategory: 'Cone', unit: 'pcs', cost_price: 25, sell_price: 35, tax_rate: 18, stock_qty: 30, reorder_level: 10 },
        { barcode: '8901000000028', name: 'Amul Cup Vanilla 100ml', sku: 'AMU-CUP-01', category: 'Ice Cream', brand: 'Amul', subcategory: 'Cup', unit: 'pcs', cost_price: 14, sell_price: 20, tax_rate: 18, stock_qty: 40, reorder_level: 10 },
        { barcode: '8901000000035', name: 'Dairy Day Chocobar', sku: 'DD-CHB-01', category: 'Ice Cream', brand: 'Dairy Day', subcategory: 'Chocobar', unit: 'pcs', cost_price: 14, sell_price: 20, tax_rate: 18, stock_qty: 35, reorder_level: 10 },
      ];
      const csv = makeCsv(sample, ['barcode', 'name', 'sku', 'category', 'brand', 'subcategory', 'unit', 'cost_price', 'sell_price', 'tax_rate', 'stock_qty', 'reorder_level']);
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="products-template.csv"',
      });
      res.end(csv);
      return;
    }

    if (pathname === '/api/products/bulk' && method === 'POST') {
      const body = await readJsonBody(req);
      const rows = Array.isArray(body.products) ? body.products : [];
      const updateExisting = body.updateExisting !== false;
      const result = store.bulkImportProducts(rows, { updateExisting });
      return json(res, 200, result);
    }

    if (pathname.startsWith('/api/products/barcode/') && method === 'GET') {
      const barcode = decodeURIComponent(pathname.slice('/api/products/barcode/'.length));
      const product = store.getProductByBarcode(barcode);
      if (!product) return json(res, 404, { error: 'Product not found', barcode });
      return json(res, 200, { product });
    }

    if (pathname === '/api/products' && method === 'POST') {
      const body = await readJsonBody(req);
      const product = store.createProduct(body);
      return json(res, 201, { product });
    }

    const productAdjustMatch = pathname.match(/^\/api\/products\/([^/]+)\/adjust$/);
    if (productAdjustMatch && method === 'POST') {
      const body = await readJsonBody(req);
      const product = store.adjustStock(productAdjustMatch[1], body);
      return json(res, 200, { product });
    }

    const productIdMatch = pathname.match(/^\/api\/products\/([^/]+)$/);
    if (productIdMatch) {
      const id = productIdMatch[1];
      if (method === 'GET') {
        const product = store.getProductById(id);
        if (!product) return json(res, 404, { error: 'Product not found' });
        return json(res, 200, { product });
      }
      if (method === 'PUT' || method === 'PATCH') {
        const body = await readJsonBody(req);
        const product = store.updateProduct(id, body);
        return json(res, 200, { product });
      }
      if (method === 'DELETE') {
        return json(res, 200, store.deleteProduct(id));
      }
    }

    // ---- Sales & Reports ----
    if (pathname === '/api/sales' && method === 'GET') {
      const limit = reqUrl.searchParams.get('limit') || 100;
      const q = reqUrl.searchParams.get('q') || '';
      return json(res, 200, { sales: store.listSales({ limit, q }) });
    }

    if (pathname === '/api/sales/export.csv' && method === 'GET') {
      const sales = store.listSales({ limit: 500 });
      const csv = makeCsv(sales, ['invoice_no', 'created_at', 'source', 'payment_mode', 'status', 'units', 'subtotal', 'discount_amount', 'tax_total', 'grand_total', 'customer_name']);
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="sales-report.csv"',
      });
      res.end(csv);
      return;
    }

    if (pathname === '/api/sales' && method === 'POST') {
      const body = await readJsonBody(req);
      const sale = store.createSale(body);
      if (sale.session_code) {
        const saleEvt = {
          id: `sale-${sale.id}`,
          invoice_no: sale.invoice_no,
          grand_total: sale.grand_total,
          source: sale.source,
        };
        pushHubEvent(sale.session_code, 'sale_completed', saleEvt);
        broadcastSession(sale.session_code, 'sale_completed', saleEvt);
      }
      return json(res, 201, { sale });
    }

    const saleRefundMatch = pathname.match(/^\/api\/sales\/([^/]+)\/refund$/);
    if (saleRefundMatch && method === 'POST') {
      const sale = store.refundSale(saleRefundMatch[1]);
      return json(res, 200, { sale });
    }

    const saleIdMatch = pathname.match(/^\/api\/sales\/([^/]+)$/);
    if (saleIdMatch && method === 'GET') {
      const sale = store.getSaleById(saleIdMatch[1]);
      if (!sale) return json(res, 404, { error: 'Sale not found' });
      return json(res, 200, { sale });
    }

    if (pathname === '/api/logs' && method === 'GET') {
      const limit = reqUrl.searchParams.get('limit') || 150;
      const reason = reqUrl.searchParams.get('reason') || 'all';
      return json(res, 200, { logs: store.listLogs({ limit, reason }) });
    }

    if (pathname === '/api/reports/dashboard' && method === 'GET') {
      return json(res, 200, store.getDashboardReport());
    }

    // ---- Pairing Sessions & Live Scan Stream (SSE) ----
    if (pathname === '/api/sessions' && method === 'POST') {
      const body = await readJsonBody(req);
      const session = store.createSession(body.label || 'Counter 1');
      getHub(session.code);
      return json(res, 201, { session });
    }

    const sessionValidateMatch = pathname.match(/^\/api\/sessions\/([^/]+)$/);
    if (sessionValidateMatch && method === 'GET') {
      const code = sessionValidateMatch[1].toUpperCase();
      const session = store.getSession(code);
      if (!session) return json(res, 404, { error: 'Session code not found or expired' });
      const hub = getHub(code);
      return json(res, 200, {
        session,
        laptopCount: hub.laptopClients.size,
        mobileCount: hub.mobileClients.size,
      });
    }

    const sessionStreamMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/stream$/);
    if (sessionStreamMatch && method === 'GET') {
      const code = sessionStreamMatch[1].toUpperCase();
      const session = store.getSession(code);
      if (!session) return json(res, 404, { error: 'Session not found' });

      const role = reqUrl.searchParams.get('role') === 'mobile' ? 'mobile' : 'laptop';
      const clientId = reqUrl.searchParams.get('clientId') || `c-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const deviceName = reqUrl.searchParams.get('device') || (role === 'mobile' ? 'Mobile Scanner' : 'Laptop POS');

      res.socket?.setNoDelay?.(true);
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.flushHeaders?.();
      // 2KB initial comment forces Cloudflare/proxies to flush SSE frames immediately
      res.write(`:${' '.repeat(2048)}\n\n`);
      res.write(': connected\n\n');

      const hub = getHub(code);
      const ts = new Date().toISOString();
      if (role === 'mobile') {
        hub.mobileClients.set(clientId, { res, deviceName, connectedAt: ts, lastSeen: ts });
      } else {
        hub.laptopClients.add(res);
      }
      store.touchSession(code);
      broadcastStatus(code);

      req.on('close', () => {
        if (role === 'mobile') {
          hub.mobileClients.delete(clientId);
        } else {
          hub.laptopClients.delete(res);
        }
        broadcastStatus(code);
      });
      return;
    }

    const sessionEventsMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/events$/);
    if (sessionEventsMatch && method === 'GET') {
      const code = sessionEventsMatch[1].toUpperCase();
      const session = store.getSession(code);
      if (!session) return json(res, 404, { error: 'Session not found' });

      const since = Number(reqUrl.searchParams.get('since') || 0);
      const hub = getHub(code);
      const events = hub.events.filter((e) => e.seq > since);
      const mobiles = getMobileList(hub);
      return json(res, 200, {
        code,
        seq: hub.seq,
        events,
        laptopCount: hub.laptopClients.size,
        mobileCount: mobiles.length,
        mobiles,
      });
    }

    const sessionScanMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/scan$/);
    if (sessionScanMatch && method === 'POST') {
      const code = sessionScanMatch[1].toUpperCase();
      const session = store.getSession(code);
      if (!session) return json(res, 404, { error: 'Pairing session not found' });

      const body = await readJsonBody(req);
      const barcode = String(body.barcode || '').trim();
      if (!barcode) return json(res, 400, { error: 'Barcode is required' });

      const qty = Math.max(1, Math.floor(Number(body.qty) || 1));
      const device = String(body.device || 'Mobile Scanner').trim();
      const product = store.getProductByBarcode(barcode);
      store.touchSession(code);

      const eventPayload = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        barcode,
        qty,
        device,
        found: Boolean(product),
        product: product || null,
        scannedAt: new Date().toISOString(),
      };

      const hub = getHub(code);
      hub.recentScanDevices.set(device, Date.now());
      pushHubEvent(code, 'scan', eventPayload);
      for (const laptopRes of hub.laptopClients) {
        sendSSE(laptopRes, 'scan', eventPayload);
      }

      return json(res, 200, {
        delivered: hub.laptopClients.size,
        ...eventPayload,
      });
    }

    // ---- Vendor static script (html5-qrcode served locally for offline LAN) ----
    if (pathname === '/vendor/html5-qrcode.min.js') {
      const vendorPath = path.join(__dirname, 'node_modules', 'html5-qrcode', 'html5-qrcode.min.js');
      return serveFile(res, vendorPath);
    }

    // ---- Static files ----
    if (pathname === '/') {
      return serveFile(res, path.join(PUBLIC_DIR, 'index.html'));
    }
    if (pathname === '/mobile' || pathname === '/scan') {
      return serveFile(res, path.join(PUBLIC_DIR, 'mobile.html'));
    }

    const safeRel = path.normalize(pathname).replace(/^(\.\.[/\\])+/, '');
    const candidate = path.join(PUBLIC_DIR, safeRel);
    if (candidate.startsWith(PUBLIC_DIR) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return serveFile(res, candidate);
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  } catch (err) {
    const status = err.status || 500;
    console.error(`[${method} ${pathname}]`, err.message);
    return json(res, status, { error: err.message || 'Internal server error' });
  }
}

// Optional local HTTPS mode (only for LAN dev; cloud hosts like Railway/Render/Fly terminate HTTPS themselves)
const certPath = path.join(__dirname, 'certs', 'cert.pem');
const keyPath = path.join(__dirname, 'certs', 'key.pem');
const useLocalHttps =
  process.argv.includes('--https') ||
  process.env.FORCE_HTTPS === '1' ||
  (!IS_PROD && process.env.DISABLE_LOCAL_HTTPS !== '1' && fs.existsSync(certPath) && fs.existsSync(keyPath));
let server;
let scheme = 'http';

if (useLocalHttps) {
  if (fs.existsSync(certPath) && fs.existsSync(keyPath)) {
    server = https.createServer(
      { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) },
      handleRequest
    );
    scheme = 'https';
  } else {
    console.warn('Warning: certs/cert.pem or certs/key.pem not found; falling back to HTTP.');
    server = http.createServer(handleRequest);
  }
} else {
  server = http.createServer(handleRequest);
}

server.listen(PORT, HOST, () => {
  const lans = getLanAddresses();
  console.log(`\n=== ${SHOP_NAME} (ShopPulse POS) ===`);
  console.log(`Laptop POS:     ${scheme}://localhost:${PORT}/`);
  console.log(`Mobile Scanner: ${scheme}://localhost:${PORT}/mobile.html`);
  if (lans.length > 0 && !IS_PROD) {
    console.log('\nOn your shop Wi-Fi (phone):');
    for (const lan of lans) {
      console.log(`  ${scheme}://${lan.address}:${PORT}/mobile.html`);
    }
  }
  console.log(`SQLite DB:      ${store.DB_PATH}`);
  console.log(`PIN Protection: ${SHOP_PIN ? 'ENABLED' : 'OFF (set SHOP_PIN env var for cloud hosting!)'}`);
  if (IS_PROD && !SHOP_PIN) {
    console.warn('SECURITY WARNING: NODE_ENV=production without SHOP_PIN set. Anyone with the URL can access your shop!');
  }
  if (SHOP_PIN && !process.env.SESSION_SECRET) {
    console.warn('Note: SESSION_SECRET not set; logins will reset on server restart.');
  }
  console.log('');
});
