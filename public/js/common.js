// Shared utilities for Laptop POS & Mobile PWA

const CURRENCY = '₹';

function fmtMoney(n) {
  const num = Number(n) || 0;
  return `${CURRENCY}${num.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtDate(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function escHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

let SHOP_NAME = 'ShopPulse Retail Store';

async function api(url, options = {}) {
  const config = {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  };
  if (config.body && typeof config.body !== 'string') {
    config.body = JSON.stringify(config.body);
  }
  const res = await fetch(url, config);
  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await res.json() : await res.text();
  if (!res.ok) {
    if (res.status === 401 && data && data.authRequired) {
      showPinOverlay();
    }
    const msg = (data && data.error) || `Request failed (${res.status})`;
    const err = new Error(msg);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

function showPinOverlay(onSuccess = null) {
  let overlay = document.getElementById('sp-pin-overlay');
  if (overlay) {
    overlay.style.display = 'flex';
    overlay.querySelector('input')?.focus();
    return;
  }
  overlay = document.createElement('div');
  overlay.id = 'sp-pin-overlay';
  overlay.className = 'pin-overlay';
  overlay.innerHTML = `
    <div class="pin-card">
      <div class="brand-icon" style="width:46px;height:46px;margin:0 auto;font-size:18px;">SP</div>
      <h2>${escHtml(SHOP_NAME)}</h2>
      <div class="text-muted" style="font-size:13px;">Enter shop PIN to continue</div>
      <form id="sp-pin-form">
        <input id="sp-pin-input" class="pin-input" type="password" inputmode="numeric" autocomplete="current-password" placeholder="••••" required autofocus />
        <div id="sp-pin-error" class="pin-error"></div>
        <button type="submit" class="btn btn-primary btn-lg btn-block">Unlock POS</button>
      </form>
    </div>
  `;
  document.body.appendChild(overlay);
  const input = overlay.querySelector('#sp-pin-input');
  const errEl = overlay.querySelector('#sp-pin-error');
  const form = overlay.querySelector('#sp-pin-form');
  setTimeout(() => input.focus(), 50);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errEl.textContent = '';
    const btn = form.querySelector('button[type="submit"]');
    btn.disabled = true;
    btn.textContent = 'Checking...';
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin: input.value.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        errEl.textContent = data.error || 'Incorrect PIN';
        input.value = '';
        input.focus();
        return;
      }
      overlay.remove();
      if (onSuccess) onSuccess();
    } catch {
      errEl.textContent = 'Network error. Please try again.';
    } finally {
      btn.disabled = false;
      btn.textContent = 'Unlock POS';
    }
  });
}

async function ensureAuthenticated() {
  const status = await fetch('/api/auth/status', { credentials: 'same-origin' }).then((r) => r.json());
  if (status.shopName) SHOP_NAME = status.shopName;
  if (status.authRequired && !status.authenticated) {
    await new Promise((resolve) => showPinOverlay(resolve));
  }
  return status;
}

async function logoutPin() {
  await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => {});
  window.location.reload();
}

function showToast(message, type = 'default', duration = 3000) {
  let container = document.getElementById('toast-container');
  if (!container) {
    container = document.createElement('div');
    container.id = 'toast-container';
    container.className = 'toast-container';
    document.body.appendChild(container);
  }
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.25s ease';
    setTimeout(() => el.remove(), 260);
  }, duration);
}

// Short Web Audio beep for barcode scan confirmation
let audioCtx = null;
function playBeep(kind = 'ok') {
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    if (kind === 'error') {
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(220, audioCtx.currentTime);
      gain.gain.setValueAtTime(0.12, audioCtx.currentTime);
      osc.start();
      osc.stop(audioCtx.currentTime + 0.2);
    } else {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(1040, audioCtx.currentTime);
      gain.gain.setValueAtTime(0.12, audioCtx.currentTime);
      osc.start();
      osc.stop(audioCtx.currentTime + 0.09);
    }
  } catch {
    // Ignore autoplay restriction errors
  }
}

// Simple deterministic visual SVG barcode generator for printable shelf/item labels
function renderBarcodeSvg(code, height = 46) {
  const str = String(code || '000000');
  let pattern = '101'; // start guard
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    for (let b = 0; b < 7; b++) {
      pattern += ((c >> (b % 6)) ^ (i + b)) & 1 ? '1' : '0';
    }
    pattern += '0';
  }
  pattern += '101'; // end guard

  const barW = 2;
  const width = pattern.length * barW;
  let rects = '';
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i] === '1') {
      rects += `<rect x="${i * barW}" y="0" width="${barW}" height="${height}" fill="#0f172a"/>`;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" height="${height}" preserveAspectRatio="none">${rects}</svg>`;
}

function buildReceiptHtml(sale, shopName = SHOP_NAME) {
  const itemsHtml = (sale.items || [])
    .map(
      (i) => `
      <div style="margin-bottom:5px;">
        <div style="font-weight:700;">${escHtml(i.product_name)}</div>
        <div class="receipt-row">
          <span>${i.qty} x ${fmtMoney(i.unit_price)} (Tax ${i.tax_rate}%)</span>
          <span>${fmtMoney(i.line_total)}</span>
        </div>
      </div>`
    )
    .join('');

  return `
    <h4>${escHtml(shopName)}</h4>
    <div class="receipt-center" style="font-size:11px;">Retail Tax Invoice</div>
    <div class="receipt-hr"></div>
    <div class="receipt-row"><span>Invoice:</span><span>${escHtml(sale.invoice_no)}</span></div>
    <div class="receipt-row"><span>Date:</span><span>${escHtml(fmtDate(sale.created_at))}</span></div>
    <div class="receipt-row"><span>Counter:</span><span>${escHtml(sale.source === 'mobile' ? 'Mobile POS' : 'Laptop POS')}</span></div>
    <div class="receipt-row"><span>Payment:</span><span>${escHtml(sale.payment_mode)}</span></div>
    ${sale.customer_name ? `<div class="receipt-row"><span>Customer:</span><span>${escHtml(sale.customer_name)}</span></div>` : ''}
    ${sale.status === 'refunded' ? `<div class="receipt-center" style="font-weight:800;margin-top:4px;">*** REFUNDED ***</div>` : ''}
    <div class="receipt-hr"></div>
    ${itemsHtml}
    <div class="receipt-hr"></div>
    <div class="receipt-row"><span>Subtotal:</span><span>${fmtMoney(sale.subtotal)}</span></div>
    ${sale.discount_amount > 0 ? `<div class="receipt-row"><span>Discount:</span><span>-${fmtMoney(sale.discount_amount)}</span></div>` : ''}
    <div class="receipt-row"><span>Tax / GST:</span><span>${fmtMoney(sale.tax_total)}</span></div>
    <div class="receipt-row" style="font-size:15px;font-weight:800;margin-top:6px;">
      <span>TOTAL:</span><span>${fmtMoney(sale.grand_total)}</span>
    </div>
    <div class="receipt-hr"></div>
    <div class="receipt-center" style="font-size:11px;">Thank you for shopping with us!</div>
  `;
}

// Register service worker for PWA installability
function registerSW() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
}
