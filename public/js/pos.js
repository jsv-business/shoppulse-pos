// Laptop POS & Management Controller

const state = {
  products: [],
  categories: [],
  brands: [],
  subcategories: [],
  selectedCategory: 'All',
  selectedBrand: 'All',
  selectedSubcategory: 'All',
  cart: [], // { product_id, barcode, name, unit_price, tax_rate, qty, max_stock, flash }
  paymentMode: 'Cash',
  sessionCode: null,
  eventSource: null,
  serverInfo: null,
  connectedMobiles: [],
  lastUnknownBarcode: '',
};

// --- Tabs ---
function switchTab(tabName) {
  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });
  document.querySelectorAll('.view').forEach((v) => {
    v.classList.toggle('active', v.id === `view-${tabName}`);
  });
  if (tabName === 'products') loadProductsTable();
  if (tabName === 'sales') loadSalesTable();
  if (tabName === 'logs') loadLogsTable();
  if (tabName === 'reports') loadReports();
}

// --- Modal Helpers ---
function openModal(id) {
  document.getElementById(id).classList.add('open');
}
function closeModal(id) {
  document.getElementById(id).classList.remove('open');
}

// --- Data Loading ---
async function loadCatalog() {
  const data = await api('/api/products');
  state.products = data.products;
  state.categories = ['All', ...(data.categories || [])];
  state.brands = ['All', ...(data.brands || [])];
  state.subcategories = ['All', ...(data.subcategories || [])];

  if (!state.categories.includes(state.selectedCategory)) state.selectedCategory = 'All';
  if (!state.brands.includes(state.selectedBrand)) state.selectedBrand = 'All';
  if (!state.subcategories.includes(state.selectedSubcategory)) state.selectedSubcategory = 'All';

  populateFormDatalists();
  renderCategoryChips();
  renderPosSubfilters();
  renderPosGrid();
}

function populateFormDatalists() {
  const fillList = (id, vals) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.innerHTML = vals
      .filter((v) => v && v !== 'All')
      .map((v) => `<option value="${escHtml(v)}"></option>`)
      .join('');
  };
  fillList('category-options', state.categories);
  fillList('brand-options', state.brands);
  fillList('subcategory-options', state.subcategories);
}

function fillSelectOptions(selectEl, label, values, selectedValue) {
  if (!selectEl) return;
  const opts = ['All', ...values.filter((v) => v && v !== 'All')];
  selectEl.innerHTML = opts
    .map((v) => `<option value="${escHtml(v)}" ${v === selectedValue ? 'selected' : ''}>${v === 'All' ? escHtml(label) : escHtml(v)}</option>`)
    .join('');
}

function renderPosSubfilters() {
  // Show brands & sub-categories relevant to the currently selected category
  const catScoped = state.products.filter(
    (p) => state.selectedCategory === 'All' || p.category === state.selectedCategory
  );
  const brandSet = Array.from(new Set(catScoped.map((p) => (p.brand || '').trim()).filter(Boolean))).sort();
  const brandScoped = catScoped.filter(
    (p) => state.selectedBrand === 'All' || (p.brand || '').trim() === state.selectedBrand
  );
  const subSet = Array.from(new Set(brandScoped.map((p) => (p.subcategory || '').trim()).filter(Boolean))).sort();

  fillSelectOptions(document.getElementById('pos-brand-filter'), 'All Brands', brandSet, state.selectedBrand);
  fillSelectOptions(document.getElementById('pos-subcategory-filter'), 'All Sub-Categories', subSet, state.selectedSubcategory);

  const hasFilters = state.selectedCategory !== 'All' || state.selectedBrand !== 'All' || state.selectedSubcategory !== 'All';
  document.getElementById('pos-clear-filters').style.display = hasFilters ? 'inline-flex' : 'none';
}

function renderCategoryChips() {
  const container = document.getElementById('pos-categories');
  container.innerHTML = state.categories
    .map(
      (cat) =>
        `<button class="chip ${cat === state.selectedCategory ? 'active' : ''}" data-cat="${escHtml(cat)}">${escHtml(cat)}</button>`
    )
    .join('');
  container.querySelectorAll('.chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedCategory = btn.dataset.cat;
      state.selectedBrand = 'All';
      state.selectedSubcategory = 'All';
      renderCategoryChips();
      renderPosSubfilters();
      renderPosGrid();
    });
  });
}

function renderPosGrid() {
  const q = document.getElementById('pos-search').value.trim().toLowerCase();
  const filtered = state.products.filter((p) => {
    const catOk = state.selectedCategory === 'All' || p.category === state.selectedCategory;
    const brandOk = state.selectedBrand === 'All' || (p.brand || '').trim() === state.selectedBrand;
    const subOk = state.selectedSubcategory === 'All' || (p.subcategory || '').trim() === state.selectedSubcategory;
    const qOk =
      !q ||
      p.name.toLowerCase().includes(q) ||
      p.barcode.toLowerCase().includes(q) ||
      (p.sku || '').toLowerCase().includes(q) ||
      (p.category || '').toLowerCase().includes(q) ||
      (p.brand || '').toLowerCase().includes(q) ||
      (p.subcategory || '').toLowerCase().includes(q);
    return catOk && brandOk && subOk && qOk;
  });

  const grid = document.getElementById('pos-product-grid');
  if (filtered.length === 0) {
    grid.innerHTML = `<div class="card" style="grid-column:1/-1;padding:30px;text-align:center;color:var(--text-muted);">No matching products found.</div>`;
    return;
  }

  grid.innerHTML = filtered
    .map((p) => {
      const oos = p.stock_qty <= 0;
      const low = !oos && p.stock_qty <= p.reorder_level;
      const tags = [
        p.brand ? `<span class="mini-tag">${escHtml(p.brand)}</span>` : '',
        p.subcategory ? `<span class="mini-tag mini-tag-sub">${escHtml(p.subcategory)}</span>` : '',
      ].filter(Boolean).join('');
      return `
        <button class="product-tile ${oos ? 'out-of-stock' : ''}" data-id="${p.id}" ${oos ? 'disabled' : ''}>
          <div>
            <div class="product-tile-name">${escHtml(p.name)}</div>
            <div class="product-tile-meta">${escHtml(p.barcode)}</div>
            ${tags ? `<div class="product-tile-tags">${tags}</div>` : ''}
          </div>
          <div class="product-tile-footer">
            <span class="product-tile-price">${fmtMoney(p.sell_price)}</span>
            <span class="product-tile-stock" style="color:${oos ? 'var(--danger)' : low ? 'var(--warning)' : 'var(--success)'};">
              ${oos ? 'Out' : `${p.stock_qty} ${escHtml(p.unit)}`}
            </span>
          </div>
        </button>
      `;
    })
    .join('');

  grid.querySelectorAll('.product-tile').forEach((tile) => {
    tile.addEventListener('click', () => {
      const p = state.products.find((x) => x.id === tile.dataset.id);
      if (p) addToCart(p, 1, 'laptop');
    });
  });
}

// --- Cart ---
function addToCart(product, qty = 1, sourceLabel = 'laptop') {
  if (product.stock_qty <= 0) {
    playBeep('error');
    showToast(`${product.name} is out of stock`, 'error');
    return false;
  }

  const existing = state.cart.find((c) => c.product_id === product.id);
  if (existing) {
    if (existing.qty + qty > product.stock_qty) {
      playBeep('error');
      showToast(`Only ${product.stock_qty} left in stock for ${product.name}`, 'warning');
      return false;
    }
    existing.qty += qty;
    existing.max_stock = product.stock_qty;
    existing.flash = true;
  } else {
    state.cart.unshift({
      product_id: product.id,
      barcode: product.barcode,
      name: product.name,
      unit_price: product.sell_price,
      tax_rate: product.tax_rate,
      qty: Math.min(qty, product.stock_qty),
      max_stock: product.stock_qty,
      flash: true,
    });
  }

  if (sourceLabel !== 'laptop') {
    playBeep('ok');
    showLastScanBanner(`Added ${product.name} (${product.barcode})`, sourceLabel);
  }
  renderCart();
  return true;
}

function showLastScanBanner(text, source, unknownBarcode = '') {
  const banner = document.getElementById('last-scan-banner');
  document.getElementById('last-scan-text').textContent = text;
  document.getElementById('last-scan-source').textContent = source;
  const addBtn = document.getElementById('quick-add-unknown-btn');
  if (unknownBarcode) {
    state.lastUnknownBarcode = unknownBarcode;
    addBtn.style.display = 'inline-flex';
    addBtn.onclick = () => openProductForm(null, unknownBarcode);
  } else {
    addBtn.style.display = 'none';
    addBtn.onclick = null;
  }
  banner.classList.add('show');
}

function computeTotals() {
  let subtotal = 0;
  for (const item of state.cart) {
    subtotal += item.unit_price * item.qty;
  }
  subtotal = Math.round(subtotal * 100) / 100;

  const discountType = document.getElementById('discount-type').value;
  const discountVal = Math.max(0, Number(document.getElementById('discount-value').value) || 0);
  let discountAmount = 0;
  if (discountType === 'percent') {
    discountAmount = subtotal * Math.min(100, discountVal) / 100;
  } else {
    discountAmount = Math.min(subtotal, discountVal);
  }
  discountAmount = Math.round(discountAmount * 100) / 100;

  const ratio = subtotal > 0 ? (subtotal - discountAmount) / subtotal : 1;
  let taxTotal = 0;
  for (const item of state.cart) {
    const base = item.unit_price * item.qty * ratio;
    taxTotal += base * (item.tax_rate / 100);
  }
  taxTotal = Math.round(taxTotal * 100) / 100;
  const grandTotal = Math.round((subtotal - discountAmount + taxTotal) * 100) / 100;
  return { subtotal, discountType, discountVal, discountAmount, taxTotal, grandTotal };
}

function renderCart() {
  const itemsEl = document.getElementById('cart-items');
  const count = state.cart.reduce((sum, i) => sum + i.qty, 0);
  document.getElementById('cart-count').textContent = count;

  if (state.cart.length === 0) {
    itemsEl.innerHTML = `
      <div class="cart-empty">
        <div style="font-size:28px;margin-bottom:6px;">[ ]</div>
        <strong>Cart is empty</strong><br />
        <span class="text-muted">Click a product, scan with a USB scanner, or pair your mobile camera.</span>
      </div>`;
    document.getElementById('checkout-btn').disabled = true;
  } else {
    itemsEl.innerHTML = state.cart
      .map(
        (item, idx) => `
        <div class="cart-row ${item.flash ? 'just-scanned' : ''}">
          <div>
            <div class="cart-row-title">${escHtml(item.name)}</div>
            <div class="cart-row-sub">${fmtMoney(item.unit_price)} · GST ${item.tax_rate}%</div>
          </div>
          <div class="qty-control">
            <button data-act="dec" data-idx="${idx}">-</button>
            <span>${item.qty}</span>
            <button data-act="inc" data-idx="${idx}">+</button>
          </div>
          <div style="text-align:right;min-width:74px;">
            <div style="font-weight:700;">${fmtMoney(item.unit_price * item.qty)}</div>
            <button class="btn btn-sm" style="padding:1px 6px;font-size:11px;margin-top:2px;border:none;color:var(--danger);background:transparent;" data-act="rm" data-idx="${idx}">Remove</button>
          </div>
        </div>`
      )
      .join('');

    state.cart.forEach((i) => { i.flash = false; });

    itemsEl.querySelectorAll('button[data-act]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.idx);
        const item = state.cart[idx];
        if (!item) return;
        if (btn.dataset.act === 'inc') {
          if (item.qty + 1 > item.max_stock) {
            showToast(`Only ${item.max_stock} available in stock`, 'warning');
            return;
          }
          item.qty += 1;
        } else if (btn.dataset.act === 'dec') {
          item.qty -= 1;
          if (item.qty <= 0) state.cart.splice(idx, 1);
        } else if (btn.dataset.act === 'rm') {
          state.cart.splice(idx, 1);
        }
        renderCart();
      });
    });

    document.getElementById('checkout-btn').disabled = false;
  }

  const t = computeTotals();
  document.getElementById('sum-subtotal').textContent = fmtMoney(t.subtotal);
  document.getElementById('sum-discount').textContent = `-${fmtMoney(t.discountAmount)}`;
  document.getElementById('sum-tax').textContent = fmtMoney(t.taxTotal);
  document.getElementById('sum-total').textContent = fmtMoney(t.grandTotal);
}

async function lookupAndAddBarcode(barcode, qty = 1, sourceLabel = 'Barcode Input') {
  const clean = String(barcode || '').trim();
  if (!clean) return;
  let product = state.products.find((p) => p.barcode === clean);
  if (!product) {
    try {
      const res = await api(`/api/products/barcode/${encodeURIComponent(clean)}`);
      product = res.product;
    } catch {
      playBeep('error');
      showToast(`Barcode "${clean}" not found in catalog`, 'error');
      return;
    }
  }
  addToCart(product, qty, sourceLabel);
}

async function checkout() {
  if (state.cart.length === 0) return;
  const btn = document.getElementById('checkout-btn');
  btn.disabled = true;
  btn.textContent = 'Processing...';
  try {
    const t = computeTotals();
    const res = await api('/api/sales', {
      method: 'POST',
      body: {
        source: 'laptop',
        session_code: state.sessionCode,
        payment_mode: state.paymentMode,
        discount_type: t.discountType,
        discount_value: t.discountVal,
        customer_name: document.getElementById('customer-name').value.trim(),
        items: state.cart.map((c) => ({
          product_id: c.product_id,
          barcode: c.barcode,
          qty: c.qty,
        })),
      },
    });

    state.cart = [];
    document.getElementById('discount-value').value = '0';
    document.getElementById('customer-name').value = '';
    renderCart();
    await loadCatalog();
    showReceipt(res.sale);
    showToast(`Sale completed: ${res.sale.invoice_no}`, 'success');
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    btn.textContent = 'Complete Sale & Print Receipt';
    btn.disabled = state.cart.length === 0;
  }
}

function showReceipt(sale) {
  document.getElementById('receipt-content').innerHTML = buildReceiptHtml(sale);
  openModal('receipt-modal');
}

// --- Pairing Session & SSE ---
async function initPairing(forceNew = false) {
  try {
    if (!state.serverInfo) {
      state.serverInfo = await api('/api/info');
    }

    let code = !forceNew ? sessionStorage.getItem('pos_session_code') : null;
    if (code) {
      try {
        await api(`/api/sessions/${encodeURIComponent(code)}`);
      } catch {
        code = null;
      }
    }
    if (!code) {
      const created = await api('/api/sessions', { method: 'POST', body: { label: 'Main Counter' } });
      code = created.session.code;
      sessionStorage.setItem('pos_session_code', code);
    }
    state.sessionCode = code;
    updatePairModalUi();
    connectSessionStream(code);
  } catch (err) {
    showToast(`Pairing setup failed: ${err.message}`, 'error');
  }
}

function getMobileBaseUrl() {
  const host = window.location.hostname;
  const proto = window.location.protocol;
  const port = window.location.port ? `:${window.location.port}` : '';
  if ((host === 'localhost' || host === '127.0.0.1') && state.serverInfo?.primaryLanIp) {
    return `${proto}//${state.serverInfo.primaryLanIp}${port}`;
  }
  return `${proto}//${window.location.host}`;
}

function updatePairModalUi() {
  const code = state.sessionCode || '------';
  document.getElementById('pair-code-display').textContent = code;
  const mobileUrl = `${getMobileBaseUrl()}/mobile.html?pair=${encodeURIComponent(code)}`;
  const localTestUrl = `/mobile.html?pair=${encodeURIComponent(code)}`;
  document.getElementById('pair-url-input').value = mobileUrl;
  document.getElementById('open-paired-mobile-link').href = localTestUrl;

  const qrFrame = document.getElementById('pair-qr-frame');
  if (state.serverInfo?.hasQrLib) {
    qrFrame.innerHTML = `<img src="/api/qr?text=${encodeURIComponent(mobileUrl)}&t=${Date.now()}" alt="Pair Mobile QR Code" />`;
  } else {
    qrFrame.innerHTML = `<div style="padding:12px;font-size:12px;color:var(--text-muted);">QR library loading or not installed.<br/>Use the <strong>pair code</strong> or URL below.</div>`;
  }
}

function updateConnectedUi(code, mobileCount, mobiles) {
  state.connectedMobiles = mobiles || [];
  const pill = document.getElementById('scanner-status-pill');
  const txt = document.getElementById('scanner-status-text');
  const listEl = document.getElementById('pair-connected-list');

  if (mobileCount > 0) {
    pill.className = 'pill pill-online';
    txt.textContent = `${mobileCount} phone${mobileCount > 1 ? 's' : ''} paired`;
    listEl.innerHTML = state.connectedMobiles
      .map((m) => `<div style="color:var(--success);font-weight:600;">● ${escHtml(m.deviceName)}</div>`)
      .join('');
  } else {
    pill.className = 'pill pill-waiting';
    txt.textContent = `Code: ${code}`;
    listEl.textContent = 'No phones paired yet.';
  }
}

const seenEventIds = new Set();
let pollTimer = null;
let lastEventSeq = 0;

function handleIncomingScan(data) {
  if (!data) return;
  if (data.id) {
    if (seenEventIds.has(data.id)) return;
    seenEventIds.add(data.id);
    if (seenEventIds.size > 300) seenEventIds.clear();
  }

  // If Add/Edit Product modal is open, scan directly into the Barcode field!
  const prodModalOpen = document.getElementById('product-modal').classList.contains('open');
  if (prodModalOpen) {
    const inp = document.getElementById('prod-barcode');
    const hint = document.getElementById('prod-barcode-hint');
    inp.value = data.barcode;
    inp.style.transition = 'background-color 0.25s ease';
    inp.style.backgroundColor = '#dbeafe';
    setTimeout(() => { inp.style.backgroundColor = ''; }, 700);
    if (data.found && data.product) {
      playBeep('error');
      hint.style.color = 'var(--warning)';
      hint.textContent = `Barcode already used by "${data.product.name}".`;
      showToast(`Already in catalog: ${data.product.name}`, 'warning');
    } else {
      state.lastUnknownBarcode = data.barcode;
      playBeep('ok');
      hint.style.color = 'var(--success)';
      hint.textContent = `✓ Scanned from ${data.device || 'mobile'}: ${data.barcode}`;
      showToast(`Barcode filled: ${data.barcode}`, 'success');
      if (!document.getElementById('prod-name').value.trim()) {
        document.getElementById('prod-name').focus();
      }
    }
    return;
  }

  if (data.found && data.product) {
    const idx = state.products.findIndex((p) => p.id === data.product.id);
    if (idx >= 0) state.products[idx] = data.product;
    else state.products.push(data.product);
    addToCart(data.product, data.qty || 1, data.device || 'Mobile Scanner');
    if (!document.getElementById('view-pos').classList.contains('active')) {
      switchTab('pos');
    }
    showToast(`Mobile scan: ${data.product.name}`, 'success');
  } else {
    playBeep('error');
    showLastScanBanner(`Unknown barcode scanned: ${data.barcode}`, data.device || 'Mobile', data.barcode);
    showToast(`Unknown barcode: ${data.barcode}`, 'warning');
    if (!document.getElementById('view-pos').classList.contains('active')) {
      switchTab('pos');
    }
  }
}

function handleIncomingSale(data) {
  if (!data) return;
  if (data.id) {
    if (seenEventIds.has(data.id)) return;
    seenEventIds.add(data.id);
  }
  if (data.source === 'mobile') {
    loadCatalog();
    showToast(`Mobile sale ${data.invoice_no} (${fmtMoney(data.grand_total)})`, 'success');
  }
}

function connectSessionStream(code) {
  if (state.eventSource) {
    state.eventSource.close();
  }
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  lastEventSeq = 0;

  const es = new EventSource(`/api/sessions/${encodeURIComponent(code)}/stream?role=laptop`);
  state.eventSource = es;

  es.addEventListener('status', (e) => {
    const data = JSON.parse(e.data);
    updateConnectedUi(code, data.mobileCount || 0, data.mobiles || []);
  });

  es.addEventListener('scan', (e) => {
    handleIncomingScan(JSON.parse(e.data));
  });

  es.addEventListener('sale_completed', (e) => {
    handleIncomingSale(JSON.parse(e.data));
  });

  // Reliable polling fallback in case Cloudflare / proxies buffer SSE streams
  pollTimer = setInterval(async () => {
    try {
      const data = await api(`/api/sessions/${encodeURIComponent(code)}/events?since=${lastEventSeq}`);
      if (typeof data.seq === 'number') lastEventSeq = data.seq;
      updateConnectedUi(code, data.mobileCount || 0, data.mobiles || []);
      for (const evt of data.events || []) {
        if (evt.type === 'scan') handleIncomingScan(evt.data);
        else if (evt.type === 'sale_completed') handleIncomingSale(evt.data);
      }
    } catch {}
  }, 1200);
}

// --- Products Table & CRUD ---
async function loadProductsTable() {
  const q = document.getElementById('prod-search').value.trim();
  const catFilterEl = document.getElementById('prod-category-filter');
  const brandFilterEl = document.getElementById('prod-brand-filter');
  const subFilterEl = document.getElementById('prod-subcategory-filter');
  const category = catFilterEl.value || 'All';
  const brand = brandFilterEl.value || 'All';
  const subcategory = subFilterEl.value || 'All';
  const lowStock = document.getElementById('prod-low-only').checked;

  const params = new URLSearchParams();
  if (q) params.set('q', q);
  if (category && category !== 'All') params.set('category', category);
  if (brand && brand !== 'All') params.set('brand', brand);
  if (subcategory && subcategory !== 'All') params.set('subcategory', subcategory);
  if (lowStock) params.set('lowStock', 'true');
  const data = await api(`/api/products?${params.toString()}`);

  fillSelectOptions(catFilterEl, 'All Categories', data.categories || [], category);
  fillSelectOptions(brandFilterEl, 'All Brands', data.brands || [], brand);
  fillSelectOptions(subFilterEl, 'All Sub-Categories', data.subcategories || [], subcategory);

  const tbody = document.getElementById('products-tbody');
  if (data.products.length === 0) {
    tbody.innerHTML = `<tr><td colspan="11" style="text-align:center;color:var(--text-muted);padding:24px;">No products found.</td></tr>`;
    return;
  }

  tbody.innerHTML = data.products
    .map((p) => {
      const statusBadge =
        p.stock_qty <= 0
          ? `<span class="badge badge-danger">Out of Stock</span>`
          : p.stock_qty <= p.reorder_level
          ? `<span class="badge badge-warning">Low Stock</span>`
          : `<span class="badge badge-success">In Stock</span>`;
      return `
        <tr>
          <td class="mono">${escHtml(p.barcode)}</td>
          <td><strong>${escHtml(p.name)}</strong><div class="text-muted" style="font-size:11px;">${escHtml(p.sku || '')}</div></td>
          <td>${escHtml(p.category)}</td>
          <td>${p.brand ? `<span class="mini-tag">${escHtml(p.brand)}</span>` : '<span class="text-muted">-</span>'}</td>
          <td>${p.subcategory ? `<span class="mini-tag mini-tag-sub">${escHtml(p.subcategory)}</span>` : '<span class="text-muted">-</span>'}</td>
          <td class="text-right">${fmtMoney(p.cost_price)}</td>
          <td class="text-right"><strong>${fmtMoney(p.sell_price)}</strong></td>
          <td class="text-right">${p.tax_rate}%</td>
          <td class="text-right"><strong>${p.stock_qty}</strong> ${escHtml(p.unit)}</td>
          <td>${statusBadge}</td>
          <td class="text-right">
            <button class="btn btn-sm" data-act="adjust" data-id="${p.id}">Stock +/-</button>
            <button class="btn btn-sm" data-act="edit" data-id="${p.id}">Edit</button>
            <button class="btn btn-sm btn-danger" data-act="del" data-id="${p.id}">Del</button>
          </td>
        </tr>`;
    })
    .join('');

  tbody.querySelectorAll('button[data-act]').forEach((btn) => {
    const prod = data.products.find((x) => x.id === btn.dataset.id);
    btn.addEventListener('click', async () => {
      if (!prod) return;
      if (btn.dataset.act === 'edit') {
        openProductForm(prod);
      } else if (btn.dataset.act === 'adjust') {
        document.getElementById('adj-product-id').value = prod.id;
        document.getElementById('adj-product-name').textContent = prod.name;
        document.getElementById('adj-current-stock').textContent = `Current stock: ${prod.stock_qty} ${prod.unit}`;
        document.getElementById('adj-delta').value = '10';
        document.getElementById('adj-note').value = '';
        openModal('adjust-modal');
      } else if (btn.dataset.act === 'del') {
        if (!confirm(`Delete "${prod.name}"?`)) return;
        try {
          await api(`/api/products/${prod.id}`, { method: 'DELETE' });
          showToast('Product deleted', 'success');
          await loadCatalog();
          loadProductsTable();
        } catch (err) {
          showToast(err.message, 'error');
        }
      }
    });
  });
}

function openProductForm(product = null, prefillBarcode = '') {
  document.getElementById('product-modal-title').textContent = product ? 'Edit Product' : 'Add Product';
  document.getElementById('prod-id').value = product?.id || '';
  const initialBarcode = product?.barcode || prefillBarcode || state.lastUnknownBarcode || '';
  document.getElementById('prod-barcode').value = initialBarcode;
  const hint = document.getElementById('prod-barcode-hint');
  if (product) {
    hint.style.color = 'var(--text-muted)';
    hint.textContent = 'Scan with your paired phone to replace this barcode.';
  } else if (initialBarcode) {
    hint.style.color = 'var(--success)';
    hint.textContent = `✓ Pre-filled scanned barcode: ${initialBarcode} (scan again to change)`;
  } else {
    hint.style.color = 'var(--primary)';
    hint.textContent = 'Ready — scan a product barcode with your paired phone to fill automatically.';
  }
  document.getElementById('prod-sku').value = product?.sku || '';
  document.getElementById('prod-name').value = product?.name || '';
  document.getElementById('prod-category').value = product?.category || (state.selectedCategory !== 'All' ? state.selectedCategory : 'General');
  document.getElementById('prod-brand').value = product?.brand || (state.selectedBrand !== 'All' ? state.selectedBrand : '');
  document.getElementById('prod-subcategory').value = product?.subcategory || (state.selectedSubcategory !== 'All' ? state.selectedSubcategory : '');
  document.getElementById('prod-unit').value = product?.unit || 'pcs';
  document.getElementById('prod-cost').value = product?.cost_price ?? 0;
  document.getElementById('prod-sell').value = product?.sell_price ?? 0;
  document.getElementById('prod-tax').value = product?.tax_rate ?? 5;
  document.getElementById('prod-reorder').value = product?.reorder_level ?? 10;
  document.getElementById('prod-stock').value = product?.stock_qty ?? 0;
  openModal('product-modal');
  setTimeout(() => {
    if (initialBarcode) document.getElementById('prod-name').focus();
    else document.getElementById('prod-barcode').focus();
  }, 50);
}

// --- Sales History ---
async function loadSalesTable() {
  const q = document.getElementById('sales-search').value.trim();
  const data = await api(`/api/sales?q=${encodeURIComponent(q)}`);
  const tbody = document.getElementById('sales-tbody');
  if (data.sales.length === 0) {
    tbody.innerHTML = `<tr><td colspan="10" style="text-align:center;color:var(--text-muted);padding:24px;">No sales recorded yet.</td></tr>`;
    return;
  }
  tbody.innerHTML = data.sales
    .map(
      (s) => `
      <tr>
        <td class="mono"><strong>${escHtml(s.invoice_no)}</strong></td>
        <td>${escHtml(fmtDate(s.created_at))}</td>
        <td><span class="badge ${s.source === 'mobile' ? 'badge-primary' : 'badge-muted'}">${escHtml(s.source)}</span></td>
        <td>${escHtml(s.customer_name || '-')}</td>
        <td>${escHtml(s.payment_mode)}</td>
        <td class="text-right">${s.units}</td>
        <td class="text-right">${fmtMoney(s.tax_total)}</td>
        <td class="text-right"><strong>${fmtMoney(s.grand_total)}</strong></td>
        <td><span class="badge ${s.status === 'refunded' ? 'badge-danger' : 'badge-success'}">${escHtml(s.status)}</span></td>
        <td class="text-right">
          <button class="btn btn-sm" data-act="view" data-id="${s.id}">Receipt</button>
          ${s.status === 'completed' ? `<button class="btn btn-sm btn-danger" data-act="refund" data-id="${s.id}">Refund</button>` : ''}
        </td>
      </tr>`
    )
    .join('');

  tbody.querySelectorAll('button[data-act]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (btn.dataset.act === 'view') {
        const { sale } = await api(`/api/sales/${btn.dataset.id}`);
        showReceipt(sale);
      } else if (btn.dataset.act === 'refund') {
        if (!confirm('Refund this invoice and restore stock quantities?')) return;
        try {
          await api(`/api/sales/${btn.dataset.id}/refund`, { method: 'POST' });
          showToast('Invoice refunded and stock restored', 'success');
          await loadCatalog();
          loadSalesTable();
        } catch (err) {
          showToast(err.message, 'error');
        }
      }
    });
  });
}

// --- Logs ---
async function loadLogsTable() {
  const reason = document.getElementById('logs-reason-filter').value;
  const data = await api(`/api/logs?reason=${encodeURIComponent(reason)}`);
  const tbody = document.getElementById('logs-tbody');
  if (data.logs.length === 0) {
    tbody.innerHTML = `<tr><td colspan="8" style="text-align:center;color:var(--text-muted);padding:24px;">No inventory movements.</td></tr>`;
    return;
  }
  const reasonBadge = (r) => {
    if (r === 'sale') return 'badge-primary';
    if (r === 'restock' || r === 'refund') return 'badge-success';
    if (r === 'adjustment') return 'badge-warning';
    return 'badge-muted';
  };
  tbody.innerHTML = data.logs
    .map(
      (l) => `
      <tr>
        <td>${escHtml(fmtDate(l.created_at))}</td>
        <td><strong>${escHtml(l.product_name)}</strong></td>
        <td class="mono">${escHtml(l.barcode || '-')}</td>
        <td><span class="badge ${reasonBadge(l.reason)}">${escHtml(l.reason)}</span></td>
        <td class="text-right" style="font-weight:700;color:${l.change_qty >= 0 ? 'var(--success)' : 'var(--danger)'};">
          ${l.change_qty >= 0 ? `+${l.change_qty}` : l.change_qty}
        </td>
        <td class="text-right">${l.prev_qty}</td>
        <td class="text-right">${l.new_qty}</td>
        <td class="text-muted">${escHtml(l.note || '')}</td>
      </tr>`
    )
    .join('');
}

// --- Reports ---
async function loadReports() {
  const data = await api('/api/reports/dashboard');
  document.getElementById('report-kpis').innerHTML = `
    <div class="kpi-card">
      <div class="kpi-label">Today's Revenue</div>
      <div class="kpi-value" style="color:var(--primary);">${fmtMoney(data.today.revenue)}</div>
      <div class="kpi-sub">${data.today.invoices} invoices today · Tax ${fmtMoney(data.today.tax_total)}</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Today's Est. Gross Profit</div>
      <div class="kpi-value" style="color:var(--success);">${fmtMoney(data.today.est_profit)}</div>
      <div class="kpi-sub">Discounts given: ${fmtMoney(data.today.discount_total)}</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Catalog &amp; Stock Value</div>
      <div class="kpi-value">${fmtMoney(data.catalog.inventory_retail_value)}</div>
      <div class="kpi-sub">${data.catalog.total_products} products · ${data.catalog.total_units} units (cost ${fmtMoney(data.catalog.inventory_cost_value)})</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Low-Stock Alerts</div>
      <div class="kpi-value" style="color:${data.low_stock.length > 0 ? 'var(--warning)' : 'var(--success)'};">${data.low_stock.length}</div>
      <div class="kpi-sub">All-time sales: ${fmtMoney(data.all_time.revenue)} (${data.all_time.invoices} bills)</div>
    </div>
  `;

  document.getElementById('report-payments-tbody').innerHTML =
    data.payment_breakdown.length > 0
      ? data.payment_breakdown
          .map(
            (p) => `<tr><td><strong>${escHtml(p.payment_mode)}</strong></td><td class="text-right">${p.count}</td><td class="text-right">${fmtMoney(p.total)}</td></tr>`
          )
          .join('')
      : `<tr><td colspan="3" class="text-muted" style="text-align:center;padding:18px;">No completed sales yet.</td></tr>`;

  document.getElementById('report-top-tbody').innerHTML =
    data.top_products.length > 0
      ? data.top_products
          .map(
            (p) => `<tr><td><strong>${escHtml(p.product_name)}</strong></td><td class="text-right">${p.units_sold}</td><td class="text-right">${fmtMoney(p.revenue)}</td></tr>`
          )
          .join('')
      : `<tr><td colspan="3" class="text-muted" style="text-align:center;padding:18px;">No sales data yet.</td></tr>`;

  document.getElementById('report-low-tbody').innerHTML =
    data.low_stock.length > 0
      ? data.low_stock
          .map(
            (p) => `<tr><td class="mono">${escHtml(p.barcode)}</td><td><strong>${escHtml(p.name)}</strong></td><td>${escHtml(p.category)}</td><td class="text-right" style="color:var(--danger);font-weight:700;">${p.stock_qty} ${escHtml(p.unit)}</td><td class="text-right">${p.reorder_level}</td></tr>`
          )
          .join('')
      : `<tr><td colspan="5" style="text-align:center;color:var(--success);padding:18px;">All products are above reorder levels.</td></tr>`;
}

// Simple CSV parser supporting quoted fields for bulk product import
function parseCsvText(csvText) {
  const lines = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  const s = String(csvText || '').replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    const next = s[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(field.trim());
      lines.push(row);
      row = [];
      field = '';
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      row.push(field.trim());
      lines.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    lines.push(row);
  }
  if (lines.length < 2) return [];
  const headers = lines[0].map((h) => h.toLowerCase().trim());
  return lines
    .slice(1)
    .filter((cols) => cols.some((c) => c !== ''))
    .map((cols) => {
      const obj = {};
      headers.forEach((h, idx) => {
        if (!h) return;
        obj[h] = cols[idx] ?? '';
      });
      return obj;
    });
}

// --- Printable Labels ---
function openLabelsModal() {
  const html = state.products
    .map(
      (p) => `
      <div class="barcode-label">
        <div class="barcode-label-name">${escHtml(p.name)}</div>
        ${renderBarcodeSvg(p.barcode, 44)}
        <div class="mono" style="font-size:11px;margin-top:2px;">${escHtml(p.barcode)}</div>
        <div class="barcode-label-price">${fmtMoney(p.sell_price)}</div>
      </div>`
    )
    .join('');
  document.getElementById('labels-content').innerHTML = html;
  openModal('labels-modal');
}

// --- USB Keyboard-Wedge Barcode Scanner Support ---
let wedgeBuffer = '';
let wedgeTimer = null;
document.addEventListener('keydown', (e) => {
  if (!document.getElementById('view-pos').classList.contains('active')) return;
  const tag = (e.target.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
  if (e.key === 'Enter' && wedgeBuffer.length >= 4) {
    lookupAndAddBarcode(wedgeBuffer, 1, 'USB Scanner');
    wedgeBuffer = '';
    clearTimeout(wedgeTimer);
  } else if (/^[a-zA-Z0-9-]$/.test(e.key)) {
    wedgeBuffer += e.key;
    clearTimeout(wedgeTimer);
    wedgeTimer = setTimeout(() => { wedgeBuffer = ''; }, 120);
  }
});

// --- Event Bindings ---
document.addEventListener('DOMContentLoaded', async () => {
  registerSW();

  const authStatus = await ensureAuthenticated();
  if (authStatus.authRequired) {
    const logoutBtn = document.getElementById('logout-btn');
    if (logoutBtn) {
      logoutBtn.style.display = 'inline-flex';
      logoutBtn.addEventListener('click', logoutPin);
    }
  }

  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
  });

  document.querySelectorAll('.modal-backdrop').forEach((bd) => {
    bd.addEventListener('click', (e) => {
      if (e.target === bd) bd.classList.remove('open');
    });
  });

  document.getElementById('pos-search').addEventListener('input', renderPosGrid);
  document.getElementById('pos-brand-filter').addEventListener('change', (e) => {
    state.selectedBrand = e.target.value;
    state.selectedSubcategory = 'All';
    renderPosSubfilters();
    renderPosGrid();
  });
  document.getElementById('pos-subcategory-filter').addEventListener('change', (e) => {
    state.selectedSubcategory = e.target.value;
    renderPosSubfilters();
    renderPosGrid();
  });
  document.getElementById('pos-clear-filters').addEventListener('click', () => {
    state.selectedCategory = 'All';
    state.selectedBrand = 'All';
    state.selectedSubcategory = 'All';
    document.getElementById('pos-search').value = '';
    renderCategoryChips();
    renderPosSubfilters();
    renderPosGrid();
  });
  document.getElementById('pos-barcode-add').addEventListener('click', () => {
    const inp = document.getElementById('pos-barcode-input');
    lookupAndAddBarcode(inp.value, 1, 'Barcode Entry');
    inp.value = '';
    inp.focus();
  });
  document.getElementById('pos-barcode-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      document.getElementById('pos-barcode-add').click();
    }
  });

  document.getElementById('discount-type').addEventListener('change', renderCart);
  document.getElementById('discount-value').addEventListener('input', renderCart);
  document.getElementById('cart-clear-btn').addEventListener('click', () => {
    state.cart = [];
    renderCart();
  });
  document.querySelectorAll('#payment-modes .pay-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#payment-modes .pay-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.paymentMode = btn.dataset.mode;
    });
  });
  document.getElementById('checkout-btn').addEventListener('click', checkout);

  // Pair modal
  document.getElementById('pair-btn').addEventListener('click', () => {
    updatePairModalUi();
    openModal('pair-modal');
  });
  document.getElementById('scanner-status-pill').addEventListener('click', () => {
    updatePairModalUi();
    openModal('pair-modal');
  });
  document.getElementById('new-pair-code-btn').addEventListener('click', () => initPairing(true));
  document.getElementById('copy-pair-url-btn').addEventListener('click', async () => {
    const val = document.getElementById('pair-url-input').value;
    try {
      await navigator.clipboard.writeText(val);
      showToast('Mobile URL copied', 'success');
    } catch {
      document.getElementById('pair-url-input').select();
      document.execCommand('copy');
      showToast('Mobile URL copied', 'success');
    }
  });

  // Products CRUD
  document.getElementById('add-product-btn').addEventListener('click', () => openProductForm(null));
  document.getElementById('prod-gen-barcode-btn').addEventListener('click', () => {
    const code = `890${Math.floor(1000000000 + Math.random() * 8999999999)}`;
    document.getElementById('prod-barcode').value = code;
    const hint = document.getElementById('prod-barcode-hint');
    hint.style.color = 'var(--text-muted)';
    hint.textContent = `Generated internal barcode: ${code}`;
  });
  document.getElementById('print-labels-btn').addEventListener('click', openLabelsModal);
  document.getElementById('prod-search').addEventListener('input', loadProductsTable);
  document.getElementById('prod-category-filter').addEventListener('change', loadProductsTable);
  document.getElementById('prod-brand-filter').addEventListener('change', loadProductsTable);
  document.getElementById('prod-subcategory-filter').addEventListener('change', loadProductsTable);
  document.getElementById('prod-low-only').addEventListener('change', loadProductsTable);
  document.getElementById('import-csv-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const rows = parseCsvText(text);
      if (rows.length === 0) {
        showToast('No product rows found in CSV file', 'warning');
        return;
      }
      const res = await api('/api/products/bulk', {
        method: 'POST',
        body: { products: rows, updateExisting: true },
      });
      await loadCatalog();
      loadProductsTable();
      const summary = `Imported: ${res.added} added, ${res.updated} updated` + (res.skipped ? `, ${res.skipped} skipped` : '');
      showToast(summary, res.errors?.length ? 'warning' : 'success', 4500);
      if (res.errors?.length) {
        alert(`Some rows had issues:\n\n${res.errors.slice(0, 10).join('\n')}`);
      }
    } catch (err) {
      showToast(`CSV import failed: ${err.message}`, 'error');
    }
  });

  document.getElementById('product-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = document.getElementById('prod-id').value;
    const payload = {
      barcode: document.getElementById('prod-barcode').value.trim(),
      sku: document.getElementById('prod-sku').value.trim(),
      name: document.getElementById('prod-name').value.trim(),
      category: document.getElementById('prod-category').value.trim(),
      brand: document.getElementById('prod-brand').value.trim(),
      subcategory: document.getElementById('prod-subcategory').value.trim(),
      unit: document.getElementById('prod-unit').value.trim(),
      cost_price: Number(document.getElementById('prod-cost').value),
      sell_price: Number(document.getElementById('prod-sell').value),
      tax_rate: Number(document.getElementById('prod-tax').value),
      reorder_level: Number(document.getElementById('prod-reorder').value),
      stock_qty: Number(document.getElementById('prod-stock').value),
    };
    try {
      if (id) {
        await api(`/api/products/${id}`, { method: 'PUT', body: payload });
        showToast('Product updated', 'success');
      } else {
        await api('/api/products', { method: 'POST', body: payload });
        showToast('Product added', 'success');
      }
      if (payload.barcode === state.lastUnknownBarcode) {
        state.lastUnknownBarcode = '';
        document.getElementById('last-scan-banner').classList.remove('show');
      }
      closeModal('product-modal');
      await loadCatalog();
      loadProductsTable();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('adjust-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = document.getElementById('adj-product-id').value;
    try {
      await api(`/api/products/${id}/adjust`, {
        method: 'POST',
        body: {
          reason: document.getElementById('adj-reason').value,
          delta: Number(document.getElementById('adj-delta').value),
          note: document.getElementById('adj-note').value.trim(),
        },
      });
      showToast('Stock updated', 'success');
      closeModal('adjust-modal');
      await loadCatalog();
      loadProductsTable();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('sales-search').addEventListener('input', loadSalesTable);
  document.getElementById('logs-reason-filter').addEventListener('change', loadLogsTable);

  document.getElementById('print-receipt-btn').addEventListener('click', () => window.print());
  document.getElementById('print-labels-confirm-btn').addEventListener('click', () => window.print());

  await loadCatalog();
  renderCart();
  await initPairing(false);
});
