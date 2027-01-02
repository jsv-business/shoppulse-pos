// Mobile PWA Camera Barcode Scanner & Standalone Checkout

const mstate = {
  mode: 'laptop', // 'laptop' | 'mobile'
  pairCode: '',
  deviceName: localStorage.getItem('sp_device_name') || 'Mobile Scanner',
  clientId: localStorage.getItem('sp_client_id') || `m-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
  eventSource: null,
  connected: false,
  scanning: false,
  html5Qr: null,
  nativeStream: null,
  nativeTimer: null,
  activeTrack: null,
  torchOn: false,
  zoomed: false,
  selectedCameraId: localStorage.getItem('sp_camera_id') || '',
  lastBarcode: '',
  lastScanTime: 0,
  products: [],
  history: [],
  cart: [],
  offlineQueue: JSON.parse(localStorage.getItem('sp_offline_queue') || '[]'),
};
localStorage.setItem('sp_client_id', mstate.clientId);

const SCAN_DEBOUNCE_MS = 1400;

function switchMobileTab(tab) {
  document.querySelectorAll('.bottom-nav button').forEach((b) => {
    b.classList.toggle('active', b.dataset.mtab === tab);
  });
  document.querySelectorAll('.view').forEach((v) => {
    v.classList.toggle('active', v.id === `mview-${tab}`);
  });
  if (tab === 'stock') renderStockList(document.getElementById('stock-search-input').value);
}

function setMode(mode) {
  mstate.mode = mode;
  document.getElementById('mode-send-laptop').classList.toggle('active', mode === 'laptop');
  document.getElementById('mode-mobile-bill').classList.toggle('active', mode === 'mobile');
  document.getElementById('mobile-cart-card').style.display = mode === 'mobile' ? 'block' : 'none';
  document.getElementById('mobile-subtitle').textContent =
    mode === 'laptop' ? (mstate.pairCode ? `Paired: ${mstate.pairCode}` : 'Not paired to laptop') : 'Standalone Mobile POS';
}

function updatePairBadge() {
  const pill = document.getElementById('mobile-pair-pill');
  const txt = document.getElementById('mobile-pair-text');
  const discBtn = document.getElementById('disconnect-pair-btn');

  if (mstate.pairCode && mstate.connected) {
    pill.className = 'pill pill-online';
    txt.textContent = mstate.pairCode;
    discBtn.style.display = 'inline-flex';
  } else if (mstate.pairCode) {
    pill.className = 'pill pill-waiting';
    txt.textContent = 'Connecting...';
    discBtn.style.display = 'inline-flex';
  } else {
    pill.className = 'pill pill-neutral';
    txt.textContent = 'Unpaired';
    discBtn.style.display = 'none';
  }
  setMode(mstate.mode);
}

function saveOfflineQueue() {
  localStorage.setItem('sp_offline_queue', JSON.stringify(mstate.offlineQueue));
  const badge = document.getElementById('offline-queue-badge');
  if (mstate.offlineQueue.length > 0) {
    badge.style.display = 'inline-flex';
    badge.textContent = `${mstate.offlineQueue.length} queued`;
  } else {
    badge.style.display = 'none';
  }
}

async function flushOfflineQueue() {
  if (!navigator.onLine || mstate.offlineQueue.length === 0) return;
  const remaining = [];
  for (const item of mstate.offlineQueue) {
    try {
      await api(`/api/sessions/${encodeURIComponent(item.pairCode)}/scan`, {
        method: 'POST',
        body: { barcode: item.barcode, qty: 1, device: mstate.deviceName },
      });
    } catch {
      remaining.push(item);
    }
  }
  const synced = mstate.offlineQueue.length - remaining.length;
  mstate.offlineQueue = remaining;
  saveOfflineQueue();
  if (synced > 0) showToast(`Synced ${synced} offline scan(s)`, 'success');
}

let pairHeartbeatTimer = null;

async function connectPairing(codeInput) {
  const code = String(codeInput || '').trim().toUpperCase();
  if (!code) {
    showToast('Enter a 6-character pairing code', 'warning');
    return;
  }
  try {
    await api(`/api/sessions/${encodeURIComponent(code)}`);
  } catch (err) {
    mstate.connected = false;
    updatePairBadge();
    showToast(err.message || 'Invalid pairing code', 'error');
    return;
  }

  mstate.pairCode = code;
  mstate.connected = true; // HTTP session check succeeded — don't stay stuck on "Connecting..." behind Cloudflare!
  localStorage.setItem('sp_pair_code', code);
  document.getElementById('pair-code-input').value = code;
  flushOfflineQueue();

  if (mstate.eventSource) mstate.eventSource.close();
  if (pairHeartbeatTimer) clearInterval(pairHeartbeatTimer);

  const qs = new URLSearchParams({
    role: 'mobile',
    clientId: mstate.clientId,
    device: mstate.deviceName,
  });
  const es = new EventSource(`/api/sessions/${encodeURIComponent(code)}/stream?${qs.toString()}`);
  mstate.eventSource = es;

  es.onopen = () => {
    mstate.connected = true;
    updatePairBadge();
    flushOfflineQueue();
  };
  es.addEventListener('status', () => {
    mstate.connected = true;
    updatePairBadge();
  });
  // Do not mark disconnected on transient Cloudflare SSE resets; heartbeat verifies real status
  es.onerror = () => {};

  pairHeartbeatTimer = setInterval(async () => {
    if (!mstate.pairCode) return;
    try {
      await api(`/api/sessions/${encodeURIComponent(mstate.pairCode)}`);
      if (!mstate.connected) {
        mstate.connected = true;
        updatePairBadge();
      }
      flushOfflineQueue();
    } catch (err) {
      if (err.status === 404) {
        mstate.connected = false;
        updatePairBadge();
        setScannerStatus('Pairing expired — tap Pair');
      } else if (!navigator.onLine) {
        mstate.connected = false;
        updatePairBadge();
      }
    }
  }, 15000);

  updatePairBadge();
  showToast(`Paired with Laptop (${code})`, 'success');
}

function disconnectPairing() {
  if (mstate.eventSource) mstate.eventSource.close();
  if (pairHeartbeatTimer) {
    clearInterval(pairHeartbeatTimer);
    pairHeartbeatTimer = null;
  }
  mstate.eventSource = null;
  mstate.connected = false;
  mstate.pairCode = '';
  localStorage.removeItem('sp_pair_code');
  document.getElementById('pair-code-input').value = '';
  updatePairBadge();
  showToast('Unpaired from laptop', 'default');
}

function addScanHistory(entry) {
  mstate.history.unshift(entry);
  if (mstate.history.length > 20) mstate.history.pop();
  const el = document.getElementById('mobile-scan-history');
  el.innerHTML = mstate.history
    .map(
      (h) => `
      <div class="scan-history-item">
        <div>
          <div style="font-weight:700;">${escHtml(h.name || h.barcode)}</div>
          <div class="mono text-muted" style="font-size:11px;">${escHtml(h.barcode)} · ${escHtml(h.time)}</div>
        </div>
        <span class="badge ${h.status === 'ok' ? 'badge-success' : h.status === 'queued' ? 'badge-warning' : 'badge-danger'}">${escHtml(h.label)}</span>
      </div>`
    )
    .join('');
}

async function handleBarcode(rawCode, fromCamera = false) {
  const barcode = String(rawCode || '').trim();
  if (!barcode) return;

  // Debounce rapid duplicate reads from continuous video stream
  const now = Date.now();
  if (fromCamera && barcode === mstate.lastBarcode && now - mstate.lastScanTime < SCAN_DEBOUNCE_MS) {
    return;
  }
  mstate.lastBarcode = barcode;
  mstate.lastScanTime = now;

  if (navigator.vibrate) navigator.vibrate(60);
  const timeStr = new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

  // If user scans a Pair Mobile QR code URL (?pair=XXXXXX), connect automatically!
  if (barcode.includes('pair=')) {
    try {
      const u = new URL(barcode);
      const pCode = u.searchParams.get('pair');
      if (pCode) {
        playBeep('ok');
        addScanHistory({ barcode: pCode.toUpperCase(), name: 'Paired with Laptop', time: timeStr, status: 'ok', label: 'Paired' });
        await connectPairing(pCode);
        return;
      }
    } catch {
      const m = barcode.match(/[?&]pair=([A-Za-z0-9]{4,8})/);
      if (m) {
        playBeep('ok');
        addScanHistory({ barcode: m[1].toUpperCase(), name: 'Paired with Laptop', time: timeStr, status: 'ok', label: 'Paired' });
        await connectPairing(m[1]);
        return;
      }
    }
  }

  if (mstate.mode === 'laptop') {
    if (!mstate.pairCode) {
      playBeep('error');
      showToast('Pair with Laptop first (Pair tab) or switch to Mobile Checkout', 'warning');
      switchMobileTab('pair');
      return;
    }
    try {
      const res = await api(`/api/sessions/${encodeURIComponent(mstate.pairCode)}/scan`, {
        method: 'POST',
        body: { barcode, qty: 1, device: mstate.deviceName },
      });
      if (!mstate.connected) {
        mstate.connected = true;
        updatePairBadge();
      }
      if (res.found) {
        playBeep('ok');
        setScannerStatus(`Sent ✓ ${res.product.name}`, barcode);
        addScanHistory({ barcode, name: res.product.name, time: timeStr, status: 'ok', label: 'Sent' });
        showToast(`Sent: ${res.product.name}`, 'success', 1600);
      } else {
        playBeep('error');
        setScannerStatus('Sent new barcode → Laptop', barcode);
        addScanHistory({ barcode, name: 'New item (sent to laptop)', time: timeStr, status: 'err', label: 'Not in catalog' });
        showToast(`Sent new barcode to laptop: ${barcode}`, 'warning', 2200);
      }
    } catch (err) {
      if (err.status === 401) {
        setScannerStatus('PIN login required');
        showToast('Enter shop PIN to continue', 'warning');
        return;
      }
      if (err.status === 404) {
        mstate.connected = false;
        updatePairBadge();
        playBeep('error');
        setScannerStatus('Session expired — tap Pair', barcode);
        addScanHistory({ barcode, name: 'Session expired', time: timeStr, status: 'err', label: 'Re-pair' });
        showToast('Laptop pairing expired — scan new QR code on Pair tab', 'error', 3500);
        return;
      }
      // Queue for offline retry only on real network failures
      mstate.offlineQueue.push({ pairCode: mstate.pairCode, barcode, ts: now });
      saveOfflineQueue();
      setScannerStatus('Offline — queued to sync', barcode);
      addScanHistory({ barcode, name: 'Offline queued', time: timeStr, status: 'queued', label: 'Queued' });
      showToast('Offline — scan queued to sync', 'warning');
    }
  } else {
    // Standalone mobile checkout
    let product = mstate.products.find((p) => p.barcode === barcode);
    if (!product) {
      try {
        const res = await api(`/api/products/barcode/${encodeURIComponent(barcode)}`);
        product = res.product;
      } catch {
        playBeep('error');
        addScanHistory({ barcode, name: 'Unknown item', time: timeStr, status: 'err', label: 'Not found' });
        showToast(`Not found: ${barcode}`, 'error');
        return;
      }
    }
    if (product.stock_qty <= 0) {
      playBeep('error');
      showToast(`${product.name} out of stock`, 'error');
      return;
    }
    playBeep('ok');
    const existing = mstate.cart.find((c) => c.product_id === product.id);
    if (existing) existing.qty = Math.min(product.stock_qty, existing.qty + 1);
    else mstate.cart.unshift({ product_id: product.id, barcode: product.barcode, name: product.name, unit_price: product.sell_price, tax_rate: product.tax_rate, qty: 1, max_stock: product.stock_qty });
    addScanHistory({ barcode, name: product.name, time: timeStr, status: 'ok', label: 'In Bill' });
    renderMobileCart();
  }
}

function renderMobileCart() {
  const el = document.getElementById('mcart-items');
  const count = mstate.cart.reduce((s, i) => s + i.qty, 0);
  document.getElementById('mcart-count').textContent = count;

  if (mstate.cart.length === 0) {
    el.innerHTML = `<div class="text-muted" style="text-align:center;padding:12px 0;">Scan items to add to bill.</div>`;
    document.getElementById('mcart-total').textContent = fmtMoney(0);
    document.getElementById('mcart-checkout').disabled = true;
    return;
  }

  let grandTotal = 0;
  el.innerHTML = mstate.cart
    .map((item, idx) => {
      const line = item.unit_price * item.qty * (1 + item.tax_rate / 100);
      grandTotal += line;
      return `
        <div class="scan-history-item">
          <div>
            <div style="font-weight:700;font-size:13px;">${escHtml(item.name)}</div>
            <div class="text-muted" style="font-size:11px;">${fmtMoney(item.unit_price)} + ${item.tax_rate}% GST</div>
          </div>
          <div style="display:flex;align-items:center;gap:8px;">
            <div class="qty-control">
              <button data-mact="dec" data-idx="${idx}">-</button>
              <span>${item.qty}</span>
              <button data-mact="inc" data-idx="${idx}">+</button>
            </div>
            <strong style="min-width:60px;text-align:right;">${fmtMoney(line)}</strong>
          </div>
        </div>`;
    })
    .join('');

  el.querySelectorAll('button[data-mact]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.idx);
      const item = mstate.cart[idx];
      if (!item) return;
      if (btn.dataset.mact === 'inc') item.qty = Math.min(item.max_stock, item.qty + 1);
      else {
        item.qty -= 1;
        if (item.qty <= 0) mstate.cart.splice(idx, 1);
      }
      renderMobileCart();
    });
  });

  document.getElementById('mcart-total').textContent = fmtMoney(grandTotal);
  document.getElementById('mcart-checkout').disabled = false;
}

async function mobileCheckout() {
  if (mstate.cart.length === 0) return;
  try {
    const res = await api('/api/sales', {
      method: 'POST',
      body: {
        source: 'mobile',
        session_code: mstate.pairCode || null,
        payment_mode: document.getElementById('mcart-payment').value,
        items: mstate.cart.map((c) => ({ product_id: c.product_id, barcode: c.barcode, qty: c.qty })),
      },
    });
    mstate.cart = [];
    renderMobileCart();
    await loadCatalogMobile();
    document.getElementById('mreceipt-content').innerHTML = buildReceiptHtml(res.sale);
    document.getElementById('mreceipt-modal').classList.add('open');
    showToast(`Sale ${res.sale.invoice_no} completed!`, 'success');
  } catch (err) {
    showToast(err.message, 'error');
  }
}

// --- Camera Scanning (Native BarcodeDetector priority + html5-qrcode ZXing fallback) ---
function setScannerStatus(text, lastRead = null) {
  const el = document.getElementById('scanner-engine-label');
  if (el) el.textContent = text;
  if (lastRead !== null) {
    const lr = document.getElementById('scanner-last-read');
    if (lr) lr.textContent = lastRead;
  }
}

async function populateCameras(activeDeviceId = '') {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const cams = devices.filter((d) => d.kind === 'videoinput');
    const select = document.getElementById('camera-select');
    if (!select || cams.length === 0) return;

    select.innerHTML = cams
      .map((c, idx) => {
        const label = c.label || `Camera ${idx + 1}`;
        const selected = (activeDeviceId && c.deviceId === activeDeviceId) || (!activeDeviceId && c.deviceId === mstate.selectedCameraId);
        return `<option value="${escHtml(c.deviceId)}" ${selected ? 'selected' : ''}>${escHtml(label)}</option>`;
      })
      .join('');
    document.getElementById('scanner-controls-row').style.display = 'flex';
  } catch {}
}

function setupTrackCapabilities(track) {
  mstate.activeTrack = track || null;
  mstate.torchOn = false;
  mstate.zoomed = false;
  const torchBtn = document.getElementById('torch-btn');
  const zoomBtn = document.getElementById('zoom-btn');
  torchBtn.style.display = 'none';
  zoomBtn.style.display = 'none';
  torchBtn.textContent = 'Flash';
  zoomBtn.textContent = '2x Zoom';

  if (!track || typeof track.getCapabilities !== 'function') return;
  try {
    const caps = track.getCapabilities();
    if (caps.focusMode && caps.focusMode.includes('continuous')) {
      track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
    }
    if (caps.torch) {
      torchBtn.style.display = 'inline-flex';
    }
    if (caps.zoom && caps.zoom.max >= 2) {
      zoomBtn.style.display = 'inline-flex';
    }
  } catch {}
}

async function toggleTorch() {
  if (!mstate.activeTrack) return;
  mstate.torchOn = !mstate.torchOn;
  try {
    await mstate.activeTrack.applyConstraints({ advanced: [{ torch: mstate.torchOn }] });
    document.getElementById('torch-btn').textContent = mstate.torchOn ? 'Flash Off' : 'Flash';
  } catch {
    mstate.torchOn = false;
    showToast('Flash not supported on this lens', 'warning');
  }
}

async function toggleZoom() {
  if (!mstate.activeTrack) return;
  const caps = mstate.activeTrack.getCapabilities?.() || {};
  if (!caps.zoom) return;
  mstate.zoomed = !mstate.zoomed;
  const target = mstate.zoomed ? Math.min(2, caps.zoom.max) : (caps.zoom.min || 1);
  try {
    await mstate.activeTrack.applyConstraints({ advanced: [{ zoom: target }] });
    document.getElementById('zoom-btn').textContent = mstate.zoomed ? '1x Zoom' : '2x Zoom';
  } catch {
    mstate.zoomed = false;
  }
}

async function getSupportedNativeFormats() {
  const desired = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'code_93', 'itf', 'qr_code'];
  try {
    if (typeof BarcodeDetector.getSupportedFormats === 'function') {
      const supported = await BarcodeDetector.getSupportedFormats();
      const filtered = desired.filter((f) => supported.includes(f));
      return filtered; // Return empty array if EAN/UPC aren't supported natively
    }
  } catch {}
  return desired;
}

async function startCamera(explicitDeviceId = null, forceZxingOnce = false) {
  await stopCamera();

  const warningEl = document.getElementById('camera-warning');
  warningEl.style.display = 'none';

  const isSecure = window.isSecureContext || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  if (!isSecure || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    warningEl.style.display = 'block';
    warningEl.innerHTML = '<strong>Camera blocked on HTTP.</strong> Use HTTPS on your phone Wi-Fi URL for live camera video, or use the <strong>Photo</strong> button / manual barcode input below.';
    setScannerStatus('HTTPS required for live camera');
    return;
  }

  document.getElementById('scanner-placeholder').style.display = 'none';
  document.getElementById('scanner-guide').classList.add('active');
  document.getElementById('toggle-camera-btn').textContent = 'Stop Camera';
  document.getElementById('snap-scan-btn').style.display = 'inline-flex';
  mstate.scanning = true;

  const chosenId = explicitDeviceId !== null ? explicitDeviceId : mstate.selectedCameraId;
  const videoConstraint = chosenId
    ? { deviceId: { exact: chosenId }, width: { ideal: 1920 }, height: { ideal: 1080 } }
    : { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } };

  const forceZxing = forceZxingOnce || localStorage.getItem('sp_force_zxing') === '1';
  const engineBtn = document.getElementById('engine-btn');
  if (engineBtn) engineBtn.textContent = forceZxing ? 'ZXing' : 'Native';
  document.getElementById('scanner-controls-row').style.display = 'flex';

  // 1. Native hardware-accelerated BarcodeDetector (only when not forced to pure ZXing)
  if (!forceZxing && 'BarcodeDetector' in window) {
    try {
      const formats = await getSupportedNativeFormats();
      if (!formats.includes('ean_13')) {
        throw new Error('Native BarcodeDetector lacks EAN-13 support');
      }
      const detector = new BarcodeDetector({ formats });
      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraint, audio: false });
      } catch {
        // Clear stale saved camera ID and retry plain rear camera
        if (chosenId) {
          mstate.selectedCameraId = '';
          localStorage.removeItem('sp_camera_id');
        }
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
      }

      if (!mstate.scanning) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      mstate.nativeStream = stream;
      const track = stream.getVideoTracks()[0];
      const settings = track.getSettings?.() || {};
      setupTrackCapabilities(track);
      await populateCameras(settings.deviceId || '');

      const video = document.createElement('video');
      video.srcObject = stream;
      video.setAttribute('playsinline', true);
      video.playsInline = true;
      video.autoplay = true;
      video.muted = true;

      // Append to DOM before play() so Android WebView / Samsung Internet decodes frames reliably
      const reader = document.getElementById('qr-reader');
      reader.innerHTML = '';
      reader.appendChild(video);
      await video.play();

      const resLabel = `${video.videoWidth || settings.width || '?'}x${video.videoHeight || settings.height || '?'}`;
      setScannerStatus(`Native · ${resLabel} · Ready`);

      // Offscreen fallback canvas for browsers where detect(video) returns empty
      const snapCanvas = document.createElement('canvas');
      const snapCtx = snapCanvas.getContext('2d', { willReadFrequently: true });
      let busy = false;
      let errCount = 0;
      let ticks = 0;
      let emptyTicks = 0;
      mstate.nativeTimer = setInterval(async () => {
        if (!mstate.scanning || busy || video.readyState < 2) return;
        busy = true;
        ticks += 1;
        try {
          let codes = await detector.detect(video);
          if ((!codes || codes.length === 0) && ticks % 3 === 0 && video.videoWidth > 0) {
            snapCanvas.width = video.videoWidth;
            snapCanvas.height = video.videoHeight;
            snapCtx.drawImage(video, 0, 0);
            codes = await detector.detect(snapCanvas);
          }
          errCount = 0;
          if (codes && codes.length > 0 && codes[0].rawValue) {
            emptyTicks = 0;
            const val = codes[0].rawValue;
            setScannerStatus(`Detected ${codes[0].format || 'barcode'}`, val);
            // Fire without blocking the camera loop over slow mobile networks
            handleBarcode(val, true).catch(() => {});
          } else {
            emptyTicks += 1;
            // Once barcode leaves frame for ~0.6s, allow re-scanning the same item immediately
            if (emptyTicks >= 4) mstate.lastBarcode = '';
            if (ticks % 10 === 0) {
              setScannerStatus(`Native · ${resLabel} · #${ticks}`);
            }
          }
        } catch (err) {
          errCount += 1;
          setScannerStatus(`Native err (${errCount}): ${err?.message || 'detect failed'}`);
          if (errCount >= 3) {
            console.warn('Native detect failing repeatedly, switching to pure ZXing for this session:', err);
            busy = false;
            startCamera(explicitDeviceId, true);
            return;
          }
        } finally {
          busy = false;
        }
      }, 150);
      return;
    } catch (err) {
      console.warn('Native BarcodeDetector failed, falling back to pure ZXing:', err);
    }
  }

  // 2. Pure ZXing JS (explicitly disable experimental BarcodeDetector so toggle genuinely switches engines!)
  if (typeof Html5Qrcode !== 'undefined') {
    try {
      const f = typeof Html5QrcodeSupportedFormats !== 'undefined' ? Html5QrcodeSupportedFormats : null;
      const formatsToSupport = f
        ? [f.EAN_13, f.EAN_8, f.UPC_A, f.UPC_E, f.CODE_128, f.CODE_39, f.ITF, f.QR_CODE].filter((x) => x !== undefined)
        : undefined;

      if (engineBtn) engineBtn.textContent = 'ZXing';
      mstate.html5Qr = new Html5Qrcode('qr-reader', {
        formatsToSupport,
        experimentalFeatures: { useBarCodeDetectorIfSupported: false },
        verbose: false,
      });

      const zxingConstraint = chosenId
        ? { deviceId: { exact: chosenId } }
        : { facingMode: 'environment' };

      const startOpts = {
        fps: 15,
        disableFlip: false,
      };
      const onDecoded = (decodedText, decodedResult) => {
        const fmt = decodedResult?.result?.format?.formatName || 'barcode';
        setScannerStatus(`Detected ${fmt}`, decodedText);
        handleBarcode(decodedText, true);
      };

      try {
        await mstate.html5Qr.start(zxingConstraint, startOpts, onDecoded, () => {});
      } catch (firstErr) {
        // Stale saved camera ID or strict constraint on Android: clear saved ID and retry plain rear camera
        if (chosenId) {
          mstate.selectedCameraId = '';
          localStorage.removeItem('sp_camera_id');
        }
        console.warn('ZXing start retry with plain facingMode:', firstErr);
        try { await mstate.html5Qr.clear(); } catch {}
        mstate.html5Qr = new Html5Qrcode('qr-reader', {
          formatsToSupport,
          experimentalFeatures: { useBarCodeDetectorIfSupported: false },
          verbose: false,
        });
        await mstate.html5Qr.start({ facingMode: 'environment' }, startOpts, onDecoded, () => {});
      }

      // Hide html5-qrcode's extra duplicate shade since we provide our own clean horizontal guide
      document.getElementById('scanner-guide').classList.add('active');
      const vid = document.querySelector('#qr-reader video');
      const track = vid?.srcObject?.getVideoTracks?.()[0];
      if (track) {
        setupTrackCapabilities(track);
        await populateCameras(track.getSettings?.().deviceId || '');
        setScannerStatus(`ZXing · ${vid.videoWidth || '?'}x${vid.videoHeight || '?'} · Tap video to focus`);
      } else {
        setScannerStatus('ZXing scan active · Tap video to focus');
      }
      return;
    } catch (err) {
      warningEl.style.display = 'block';
      warningEl.textContent = `Camera error: ${err?.message || err}`;
      setScannerStatus('Camera error');
      await stopCamera();
      return;
    }
  }

  warningEl.style.display = 'block';
  warningEl.textContent = 'No camera barcode decoder available in this browser. Use Photo or manual entry.';
  setScannerStatus('Decoder unavailable');
  await stopCamera();
}

async function stopCamera() {
  mstate.scanning = false;
  document.getElementById('toggle-camera-btn').textContent = 'Start Camera';
  document.getElementById('snap-scan-btn').style.display = 'none';
  document.getElementById('scanner-guide')?.classList.remove('active');
  if (mstate.nativeTimer) {
    clearInterval(mstate.nativeTimer);
    mstate.nativeTimer = null;
  }
  if (mstate.html5Qr) {
    try { await mstate.html5Qr.stop(); } catch {}
    try { mstate.html5Qr.clear(); } catch {}
    mstate.html5Qr = null;
  }
  if (mstate.nativeStream) {
    mstate.nativeStream.getTracks().forEach((t) => t.stop());
    mstate.nativeStream = null;
  }
  mstate.activeTrack = null;
  document.getElementById('torch-btn').style.display = 'none';
  document.getElementById('zoom-btn').style.display = 'none';
  document.getElementById('qr-reader').innerHTML = '';
  document.getElementById('scanner-placeholder').style.display = 'block';
  setScannerStatus('Camera idle');
}

async function triggerRefocus() {
  const frame = document.querySelector('.scanner-guide-frame');
  if (frame) {
    frame.style.borderColor = '#22c55e';
    setTimeout(() => { frame.style.borderColor = ''; }, 350);
  }
  const track = mstate.activeTrack;
  if (!track || typeof track.applyConstraints !== 'function') return;
  try {
    const caps = track.getCapabilities?.() || {};
    if (caps.focusMode?.includes('single-shot')) {
      await track.applyConstraints({ advanced: [{ focusMode: 'single-shot' }] });
      setTimeout(() => {
        if (caps.focusMode?.includes('continuous')) {
          track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
        }
      }, 600);
    } else if (caps.focusMode?.includes('continuous')) {
      await track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] });
    }
    showToast('Refocusing camera...', 'default', 900);
  } catch {}
}

async function makeHighContrastFile(file) {
  const bitmap = await createImageBitmap(file);
  const maxDim = 1400;
  const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bitmap, 0, 0, w, h);
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    // High-contrast grayscale boosts dark bars on yellow/glossy packaging
    const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    const boosted = lum < 128 ? Math.max(0, (lum - 35) * 1.45) : Math.min(255, (lum - 128) * 1.65 + 150);
    d[i] = d[i + 1] = d[i + 2] = boosted;
  }
  ctx.putImageData(img, 0, 0);
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob ? new File([blob], 'scan-hc.png', { type: 'image/png' }) : file), 'image/png');
  });
}

async function snapAndDecodeLiveFrame() {
  const video = document.querySelector('#qr-reader video');
  if (!video || video.readyState < 2 || !video.videoWidth) {
    showToast('Start camera first', 'warning');
    return;
  }
  setScannerStatus('Snapping frame...');
  const canvas = document.createElement('canvas');
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

  // Also prepare a cropped center horizontal band for tough 1D retail barcodes
  const crop = document.createElement('canvas');
  crop.width = Math.round(canvas.width * 0.92);
  crop.height = Math.round(canvas.height * 0.45);
  crop.getContext('2d').drawImage(
    canvas,
    Math.round(canvas.width * 0.04),
    Math.round(canvas.height * 0.275),
    crop.width,
    crop.height,
    0,
    0,
    crop.width,
    crop.height
  );

  // Try native BarcodeDetector first on full + crop
  if ('BarcodeDetector' in window) {
    try {
      const formats = await getSupportedNativeFormats();
      if (formats.includes('ean_13')) {
        const detector = new BarcodeDetector({ formats });
        for (const src of [canvas, crop]) {
          const codes = await detector.detect(src);
          if (codes.length > 0 && codes[0].rawValue) {
            setScannerStatus(`Snap (${codes[0].format || 'barcode'})`, codes[0].rawValue);
            await handleBarcode(codes[0].rawValue, false);
            return;
          }
        }
      }
    } catch {}
  }

  // Fallback: pure ZXing on full frame, cropped band, then high-contrast retry
  const blobFull = await new Promise((r) => canvas.toBlob(r, 'image/png'));
  const blobCrop = await new Promise((r) => crop.toBlob(r, 'image/png'));
  const fileFull = new File([blobFull], 'snap-full.png', { type: 'image/png' });
  const fileCrop = new File([blobCrop], 'snap-crop.png', { type: 'image/png' });

  if (typeof Html5Qrcode !== 'undefined') {
    const tmpId = 'qr-reader-file-tmp';
    let tmp = document.getElementById(tmpId);
    if (!tmp) {
      tmp = document.createElement('div');
      tmp.id = tmpId;
      tmp.style.display = 'none';
      document.body.appendChild(tmp);
    }
    const qr = new Html5Qrcode(tmpId);
    const candidates = [fileCrop, fileFull, await makeHighContrastFile(fileCrop), await makeHighContrastFile(fileFull)];
    for (const c of candidates) {
      try {
        const text = await qr.scanFile(c, false);
        qr.clear();
        setScannerStatus('Snap read', text);
        await handleBarcode(text, false);
        return;
      } catch {}
    }
    try { qr.clear(); } catch {}
  }
  setScannerStatus('Snap missed — move closer/tap Flash');
  showToast('Could not read that frame — tap Flash or try Photo', 'warning');
}

async function scanFromImageFile(file) {
  if (!file) return;
  setScannerStatus('Reading photo...');

  // Prefer native BarcodeDetector for still images too
  if ('BarcodeDetector' in window) {
    try {
      const bitmap = await createImageBitmap(file);
      const formats = await getSupportedNativeFormats();
      if (formats.includes('ean_13')) {
        const detector = new BarcodeDetector({ formats });
        const codes = await detector.detect(bitmap);
        if (codes.length > 0 && codes[0].rawValue) {
          setScannerStatus(`Photo read (${codes[0].format || 'barcode'})`, codes[0].rawValue);
          await handleBarcode(codes[0].rawValue, false);
          return;
        }
      }
    } catch {}
  }

  if (typeof Html5Qrcode !== 'undefined') {
    const tmpId = 'qr-reader-file-tmp';
    let tmp = document.getElementById(tmpId);
    if (!tmp) {
      tmp = document.createElement('div');
      tmp.id = tmpId;
      tmp.style.display = 'none';
      document.body.appendChild(tmp);
    }
    const qr = new Html5Qrcode(tmpId);
    // Try original image first, then high-contrast grayscale retry for glossy/yellow labels
    for (const attempt of [file, await makeHighContrastFile(file)]) {
      try {
        const text = await qr.scanFile(attempt, false);
        qr.clear();
        setScannerStatus('Photo read', text);
        await handleBarcode(text, false);
        return;
      } catch {}
    }
    try { qr.clear(); } catch {}
    setScannerStatus('No barcode found in photo');
    showToast('Could not detect a barcode in that photo — pull back slightly with less glare', 'warning');
    return;
  }
  showToast('Photo scanning unavailable; type barcode instead', 'warning');
}

// --- Stock Tab ---
async function loadCatalogMobile() {
  try {
    const data = await api('/api/products');
    mstate.products = data.products;
    const quick = document.getElementById('quick-barcodes');
    quick.innerHTML = mstate.products
      .slice(0, 6)
      .map(
        (p) => `<button class="btn btn-sm" data-quick="${escHtml(p.barcode)}">${escHtml(p.name.split(' ').slice(0, 2).join(' '))}</button>`
      )
      .join('');
    quick.querySelectorAll('button[data-quick]').forEach((b) => {
      b.addEventListener('click', () => handleBarcode(b.dataset.quick, false));
    });
  } catch {}
}

function renderStockList(q = '') {
  const query = String(q || '').trim().toLowerCase();
  const list = mstate.products.filter(
    (p) =>
      !query ||
      p.name.toLowerCase().includes(query) ||
      p.barcode.toLowerCase().includes(query) ||
      (p.brand || '').toLowerCase().includes(query) ||
      (p.subcategory || '').toLowerCase().includes(query) ||
      (p.category || '').toLowerCase().includes(query)
  );
  const container = document.getElementById('stock-results');
  if (list.length === 0) {
    container.innerHTML = `<div class="text-muted" style="text-align:center;padding:18px;">No matching products.</div>`;
    return;
  }
  container.innerHTML = list
    .map(
      (p) => {
        const meta = [p.brand, p.subcategory].filter(Boolean).join(' · ');
        return `
      <div class="scan-history-item">
        <div>
          <div style="font-weight:700;">${escHtml(p.name)}</div>
          ${meta ? `<div style="font-size:11px;color:var(--primary);font-weight:600;">${escHtml(meta)}</div>` : ''}
          <div class="mono text-muted" style="font-size:11px;">${escHtml(p.barcode)} · ${fmtMoney(p.sell_price)}</div>
        </div>
        <div style="display:flex;align-items:center;gap:6px;">
          <span class="badge ${p.stock_qty <= p.reorder_level ? 'badge-warning' : 'badge-success'}">${p.stock_qty} ${escHtml(p.unit)}</span>
          <button class="btn btn-sm" data-sadd="${p.id}" data-delta="-1">-1</button>
          <button class="btn btn-sm btn-primary" data-sadd="${p.id}" data-delta="5">+5</button>
        </div>
      </div>`;
      }
    )
    .join('');

  container.querySelectorAll('button[data-sadd]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        const res = await api(`/api/products/${btn.dataset.sadd}/adjust`, {
          method: 'POST',
          body: {
            delta: Number(btn.dataset.delta),
            reason: Number(btn.dataset.delta) > 0 ? 'restock' : 'adjustment',
            note: 'Updated from Mobile Scanner',
          },
        });
        const idx = mstate.products.findIndex((p) => p.id === res.product.id);
        if (idx >= 0) mstate.products[idx] = res.product;
        playBeep('ok');
        showToast(`${res.product.name}: ${res.product.stock_qty} in stock`, 'success', 1500);
        renderStockList(document.getElementById('stock-search-input').value);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });
}

// --- Init ---
document.addEventListener('DOMContentLoaded', async () => {
  registerSW();
  saveOfflineQueue();

  const authStatus = await ensureAuthenticated();
  if (authStatus.authRequired) {
    const mLogout = document.getElementById('mobile-logout-btn');
    if (mLogout) {
      mLogout.style.display = 'inline-flex';
      mLogout.addEventListener('click', logoutPin);
    }
  }

  document.getElementById('device-name-input').value = mstate.deviceName;

  document.querySelectorAll('.bottom-nav button').forEach((btn) => {
    btn.addEventListener('click', () => switchMobileTab(btn.dataset.mtab));
  });

  document.getElementById('mode-send-laptop').addEventListener('click', () => setMode('laptop'));
  document.getElementById('mode-mobile-bill').addEventListener('click', () => setMode('mobile'));

  document.getElementById('scanner-box').addEventListener('click', () => {
    if (mstate.scanning) triggerRefocus();
  });

  document.getElementById('toggle-camera-btn').addEventListener('click', () => {
    if (mstate.scanning) stopCamera();
    else startCamera();
  });

  document.getElementById('snap-scan-btn').addEventListener('click', snapAndDecodeLiveFrame);

  document.getElementById('camera-select').addEventListener('change', (e) => {
    mstate.selectedCameraId = e.target.value;
    localStorage.setItem('sp_camera_id', mstate.selectedCameraId);
    if (mstate.scanning) startCamera(mstate.selectedCameraId);
  });

  document.getElementById('engine-btn').addEventListener('click', () => {
    const next = localStorage.getItem('sp_force_zxing') === '1' ? '0' : '1';
    localStorage.setItem('sp_force_zxing', next);
    document.getElementById('engine-btn').textContent = next === '1' ? 'ZXing' : 'Native';
    showToast(`Scanner engine: ${next === '1' ? 'Pure ZXing JS' : 'Native Chrome'}`, 'default', 1600);
    if (mstate.scanning) startCamera(mstate.selectedCameraId || null);
  });
  document.getElementById('torch-btn').addEventListener('click', toggleTorch);
  document.getElementById('zoom-btn').addEventListener('click', toggleZoom);

  document.getElementById('barcode-file-input').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) scanFromImageFile(file);
    e.target.value = '';
  });

  document.getElementById('mobile-manual-send').addEventListener('click', () => {
    const inp = document.getElementById('mobile-manual-barcode');
    handleBarcode(inp.value, false);
    inp.value = '';
  });
  document.getElementById('mobile-manual-barcode').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      document.getElementById('mobile-manual-send').click();
    }
  });

  document.getElementById('mcart-clear').addEventListener('click', () => {
    mstate.cart = [];
    renderMobileCart();
  });
  document.getElementById('mcart-checkout').addEventListener('click', mobileCheckout);
  document.getElementById('mreceipt-close').addEventListener('click', () => {
    document.getElementById('mreceipt-modal').classList.remove('open');
  });

  document.getElementById('stock-lookup-btn').addEventListener('click', () => {
    renderStockList(document.getElementById('stock-search-input').value);
  });
  document.getElementById('stock-search-input').addEventListener('input', (e) => {
    renderStockList(e.target.value);
  });

  document.getElementById('connect-pair-btn').addEventListener('click', () => {
    const name = document.getElementById('device-name-input').value.trim() || 'Mobile Scanner';
    mstate.deviceName = name;
    localStorage.setItem('sp_device_name', name);
    connectPairing(document.getElementById('pair-code-input').value);
  });
  document.getElementById('disconnect-pair-btn').addEventListener('click', disconnectPairing);

  window.addEventListener('online', flushOfflineQueue);

  await loadCatalogMobile();
  renderMobileCart();

  // Auto-pair from QR URL query param (?pair=XXXXXX) or saved code
  const params = new URLSearchParams(window.location.search);
  const urlPair = params.get('pair');
  const savedPair = localStorage.getItem('sp_pair_code');
  if (urlPair) {
    await connectPairing(urlPair);
  } else if (savedPair) {
    await connectPairing(savedPair);
  } else {
    updatePairBadge();
  }
});
