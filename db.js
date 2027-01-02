const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const DB_PATH = process.env.DB_PATH
  ? path.resolve(process.env.DB_PATH)
  : path.join(__dirname, 'data', 'retail.db');
const DATA_DIR = path.dirname(DB_PATH);
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const db = new DatabaseSync(DB_PATH);

db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

function initSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS products (
      id TEXT PRIMARY KEY,
      barcode TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      sku TEXT,
      category TEXT DEFAULT 'General',
      brand TEXT DEFAULT '',
      subcategory TEXT DEFAULT '',
      unit TEXT DEFAULT 'pcs',
      cost_price REAL NOT NULL DEFAULT 0,
      sell_price REAL NOT NULL DEFAULT 0,
      tax_rate REAL NOT NULL DEFAULT 0,
      stock_qty INTEGER NOT NULL DEFAULT 0,
      reorder_level INTEGER NOT NULL DEFAULT 10,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sales (
      id TEXT PRIMARY KEY,
      invoice_no TEXT UNIQUE NOT NULL,
      source TEXT NOT NULL DEFAULT 'laptop',
      session_code TEXT,
      subtotal REAL NOT NULL DEFAULT 0,
      discount_type TEXT DEFAULT 'flat',
      discount_value REAL NOT NULL DEFAULT 0,
      discount_amount REAL NOT NULL DEFAULT 0,
      tax_total REAL NOT NULL DEFAULT 0,
      grand_total REAL NOT NULL DEFAULT 0,
      payment_mode TEXT NOT NULL DEFAULT 'Cash',
      status TEXT NOT NULL DEFAULT 'completed',
      customer_name TEXT,
      customer_phone TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sale_items (
      id TEXT PRIMARY KEY,
      sale_id TEXT NOT NULL,
      product_id TEXT,
      barcode TEXT,
      product_name TEXT NOT NULL,
      qty INTEGER NOT NULL,
      cost_price REAL NOT NULL DEFAULT 0,
      unit_price REAL NOT NULL DEFAULT 0,
      tax_rate REAL NOT NULL DEFAULT 0,
      tax_amount REAL NOT NULL DEFAULT 0,
      line_total REAL NOT NULL DEFAULT 0,
      FOREIGN KEY (sale_id) REFERENCES sales(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS inventory_logs (
      id TEXT PRIMARY KEY,
      product_id TEXT,
      product_name TEXT NOT NULL,
      barcode TEXT,
      change_qty INTEGER NOT NULL,
      prev_qty INTEGER NOT NULL,
      new_qty INTEGER NOT NULL,
      reason TEXT NOT NULL,
      note TEXT,
      reference_id TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS scan_sessions (
      code TEXT PRIMARY KEY,
      label TEXT DEFAULT 'Counter 1',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      last_activity TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_products_barcode ON products(barcode);
    CREATE INDEX IF NOT EXISTS idx_sales_created_at ON sales(created_at);
    CREATE INDEX IF NOT EXISTS idx_logs_created_at ON inventory_logs(created_at);
  `);

  // Safe migration for existing SQLite databases created before brand/subcategory were added
  const cols = new Set(db.prepare('PRAGMA table_info(products)').all().map((c) => c.name));
  if (!cols.has('brand')) {
    db.exec("ALTER TABLE products ADD COLUMN brand TEXT DEFAULT '';");
  }
  if (!cols.has('subcategory')) {
    db.exec("ALTER TABLE products ADD COLUMN subcategory TEXT DEFAULT '';");
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_products_brand ON products(brand);');
  db.exec('CREATE INDEX IF NOT EXISTS idx_products_subcategory ON products(subcategory);');
}

function nowIso() {
  return new Date().toISOString();
}

function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

function newId() {
  return crypto.randomUUID();
}

function generateSessionCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  const bytes = crypto.randomBytes(6);
  for (let i = 0; i < 6; i++) {
    code += chars[bytes[i] % chars.length];
  }
  return code;
}

function seedIfEmpty() {
  const count = db.prepare('SELECT COUNT(*) as c FROM products').get().c;
  if (count > 0) return;

  const seedProducts = [
    { barcode: '8901058000016', name: 'Basmati Rice 1kg', sku: 'GRC-001', category: 'Groceries', unit: 'pack', cost_price: 92, sell_price: 120, tax_rate: 5, stock_qty: 45, reorder_level: 12 },
    { barcode: '8901058000023', name: 'Whole Wheat Flour 5kg', sku: 'GRC-002', category: 'Groceries', unit: 'bag', cost_price: 195, sell_price: 245, tax_rate: 5, stock_qty: 28, reorder_level: 8 },
    { barcode: '8901058000030', name: 'Sunflower Cooking Oil 1L', sku: 'GRC-003', category: 'Groceries', unit: 'btl', cost_price: 128, sell_price: 155, tax_rate: 5, stock_qty: 34, reorder_level: 10 },
    { barcode: '8901491101837', name: 'Classic Salted Chips 90g', sku: 'SNK-001', category: 'Snacks', unit: 'pack', cost_price: 14, sell_price: 20, tax_rate: 12, stock_qty: 60, reorder_level: 15 },
    { barcode: '8901725181222', name: 'Roasted Almonds 200g', sku: 'SNK-002', category: 'Snacks', unit: 'pack', cost_price: 180, sell_price: 240, tax_rate: 12, stock_qty: 9, reorder_level: 10 },
    { barcode: '8902080100015', name: 'Cold Brew Coffee Can 250ml', sku: 'BEV-001', category: 'Beverages', unit: 'can', cost_price: 55, sell_price: 85, tax_rate: 18, stock_qty: 24, reorder_level: 8 },
    { barcode: '8902080100022', name: 'Orange Juice 1L', sku: 'BEV-002', category: 'Beverages', unit: 'box', cost_price: 78, sell_price: 110, tax_rate: 12, stock_qty: 7, reorder_level: 10 },
    { barcode: '8901030865224', name: 'Herbal Shampoo 340ml', sku: 'PRC-001', category: 'Personal Care', unit: 'btl', cost_price: 165, sell_price: 225, tax_rate: 18, stock_qty: 19, reorder_level: 6 },
    { barcode: '8901030865231', name: 'Mint Toothpaste 150g', sku: 'PRC-002', category: 'Personal Care', unit: 'tube', cost_price: 68, sell_price: 95, tax_rate: 18, stock_qty: 42, reorder_level: 12 },
    { barcode: '8901030865248', name: 'Hand Wash Refill 750ml', sku: 'HSH-001', category: 'Household', unit: 'pouch', cost_price: 88, sell_price: 125, tax_rate: 18, stock_qty: 5, reorder_level: 10 },
    { barcode: '8901030865255', name: 'Dishwash Liquid Gel 500ml', sku: 'HSH-002', category: 'Household', unit: 'btl', cost_price: 82, sell_price: 115, tax_rate: 18, stock_qty: 22, reorder_level: 8 },
    { barcode: '8906009560012', name: 'Filter Coffee Powder 250g', sku: 'BEV-003', category: 'Beverages', unit: 'pack', cost_price: 110, sell_price: 150, tax_rate: 5, stock_qty: 16, reorder_level: 6 },
  ];

  const ts = nowIso();
  const insertProduct = db.prepare(`
    INSERT INTO products (id, barcode, name, sku, category, unit, cost_price, sell_price, tax_rate, stock_qty, reorder_level, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertLog = db.prepare(`
    INSERT INTO inventory_logs (id, product_id, product_name, barcode, change_qty, prev_qty, new_qty, reason, note, reference_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  db.exec('BEGIN;');
  try {
    for (const p of seedProducts) {
      const id = newId();
      insertProduct.run(
        id, p.barcode, p.name, p.sku, p.category, p.unit,
        p.cost_price, p.sell_price, p.tax_rate, p.stock_qty, p.reorder_level,
        ts, ts
      );
      insertLog.run(
        newId(), id, p.name, p.barcode, p.stock_qty, 0, p.stock_qty,
        'initial', 'Starter catalog seed', null, ts
      );
    }
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
}

initSchema();
seedIfEmpty();

// Products
function listProducts({ q = '', category = '', brand = '', subcategory = '', lowStock = false } = {}) {
  let sql = 'SELECT * FROM products WHERE 1=1';
  const params = [];
  if (q && q.trim()) {
    sql += " AND (LOWER(name) LIKE ? OR LOWER(barcode) LIKE ? OR LOWER(COALESCE(sku, '')) LIKE ? OR LOWER(COALESCE(category, '')) LIKE ? OR LOWER(COALESCE(brand, '')) LIKE ? OR LOWER(COALESCE(subcategory, '')) LIKE ?)";
    const like = `%${q.trim().toLowerCase()}%`;
    params.push(like, like, like, like, like, like);
  }
  if (category && category !== 'All') {
    sql += ' AND category = ?';
    params.push(category);
  }
  if (brand && brand !== 'All') {
    sql += ' AND brand = ?';
    params.push(brand);
  }
  if (subcategory && subcategory !== 'All') {
    sql += ' AND subcategory = ?';
    params.push(subcategory);
  }
  if (lowStock) {
    sql += ' AND stock_qty <= reorder_level';
  }
  sql += ' ORDER BY name ASC';
  return db.prepare(sql).all(...params);
}

function getProductById(id) {
  return db.prepare('SELECT * FROM products WHERE id = ?').get(id);
}

function getProductByBarcode(barcode) {
  const clean = String(barcode || '').trim();
  if (!clean) return null;
  return db.prepare('SELECT * FROM products WHERE barcode = ?').get(clean);
}

function createProduct(input) {
  const barcode = String(input.barcode || '').trim();
  const name = String(input.name || '').trim();
  if (!barcode) throw Object.assign(new Error('Barcode is required'), { status: 400 });
  if (!name) throw Object.assign(new Error('Product name is required'), { status: 400 });

  const existing = getProductByBarcode(barcode);
  if (existing) throw Object.assign(new Error(`Barcode "${barcode}" already exists (${existing.name})`), { status: 409 });

  const id = newId();
  const ts = nowIso();
  const stockQty = Math.max(0, Math.floor(Number(input.stock_qty) || 0));
  const costPrice = round2(Math.max(0, Number(input.cost_price) || 0));
  const sellPrice = round2(Math.max(0, Number(input.sell_price) || 0));
  const taxRate = round2(Math.max(0, Math.min(100, Number(input.tax_rate) || 0)));
  const reorderLevel = Math.max(0, Math.floor(Number(input.reorder_level ?? 10)));

  db.exec('BEGIN;');
  try {
    db.prepare(`
      INSERT INTO products (id, barcode, name, sku, category, brand, subcategory, unit, cost_price, sell_price, tax_rate, stock_qty, reorder_level, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      barcode,
      name,
      String(input.sku || '').trim() || `SKU-${barcode.slice(-4)}`,
      String(input.category || 'General').trim() || 'General',
      String(input.brand || '').trim(),
      String(input.subcategory || '').trim(),
      String(input.unit || 'pcs').trim() || 'pcs',
      costPrice,
      sellPrice,
      taxRate,
      stockQty,
      reorderLevel,
      ts,
      ts
    );

    if (stockQty > 0) {
      db.prepare(`
        INSERT INTO inventory_logs (id, product_id, product_name, barcode, change_qty, prev_qty, new_qty, reason, note, reference_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(newId(), id, name, barcode, stockQty, 0, stockQty, 'initial', 'Opening stock', null, ts);
    }
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  return getProductById(id);
}

function updateProduct(id, input) {
  const existing = getProductById(id);
  if (!existing) throw Object.assign(new Error('Product not found'), { status: 404 });

  const barcode = input.barcode !== undefined ? String(input.barcode).trim() : existing.barcode;
  const name = input.name !== undefined ? String(input.name).trim() : existing.name;
  if (!barcode) throw Object.assign(new Error('Barcode is required'), { status: 400 });
  if (!name) throw Object.assign(new Error('Product name is required'), { status: 400 });

  if (barcode !== existing.barcode) {
    const dup = getProductByBarcode(barcode);
    if (dup && dup.id !== id) {
      throw Object.assign(new Error(`Barcode "${barcode}" is already used by ${dup.name}`), { status: 409 });
    }
  }

  const ts = nowIso();
  const nextQty = input.stock_qty !== undefined ? Math.max(0, Math.floor(Number(input.stock_qty) || 0)) : existing.stock_qty;
  const costPrice = input.cost_price !== undefined ? round2(Math.max(0, Number(input.cost_price) || 0)) : existing.cost_price;
  const sellPrice = input.sell_price !== undefined ? round2(Math.max(0, Number(input.sell_price) || 0)) : existing.sell_price;
  const taxRate = input.tax_rate !== undefined ? round2(Math.max(0, Math.min(100, Number(input.tax_rate) || 0))) : existing.tax_rate;
  const reorderLevel = input.reorder_level !== undefined ? Math.max(0, Math.floor(Number(input.reorder_level) || 0)) : existing.reorder_level;

  db.exec('BEGIN;');
  try {
    db.prepare(`
      UPDATE products
      SET barcode = ?, name = ?, sku = ?, category = ?, brand = ?, subcategory = ?, unit = ?, cost_price = ?, sell_price = ?, tax_rate = ?, stock_qty = ?, reorder_level = ?, updated_at = ?
      WHERE id = ?
    `).run(
      barcode,
      name,
      input.sku !== undefined ? String(input.sku).trim() : existing.sku,
      input.category !== undefined ? String(input.category).trim() || 'General' : existing.category,
      input.brand !== undefined ? String(input.brand).trim() : (existing.brand || ''),
      input.subcategory !== undefined ? String(input.subcategory).trim() : (existing.subcategory || ''),
      input.unit !== undefined ? String(input.unit).trim() || 'pcs' : existing.unit,
      costPrice,
      sellPrice,
      taxRate,
      nextQty,
      reorderLevel,
      ts,
      id
    );

    const diff = nextQty - existing.stock_qty;
    if (diff !== 0) {
      db.prepare(`
        INSERT INTO inventory_logs (id, product_id, product_name, barcode, change_qty, prev_qty, new_qty, reason, note, reference_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(newId(), id, name, barcode, diff, existing.stock_qty, nextQty, 'adjustment', 'Edited via product form', null, ts);
    }
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  return getProductById(id);
}

function adjustStock(id, { delta, setQty, reason = 'adjustment', note = '' } = {}) {
  const existing = getProductById(id);
  if (!existing) throw Object.assign(new Error('Product not found'), { status: 404 });

  let newQty;
  if (setQty !== undefined && setQty !== null && setQty !== '') {
    newQty = Math.max(0, Math.floor(Number(setQty)));
  } else {
    const change = Math.floor(Number(delta) || 0);
    if (change === 0) return existing;
    newQty = Math.max(0, existing.stock_qty + change);
  }
  const actualChange = newQty - existing.stock_qty;
  const ts = nowIso();

  db.exec('BEGIN;');
  try {
    db.prepare('UPDATE products SET stock_qty = ?, updated_at = ? WHERE id = ?').run(newQty, ts, id);
    db.prepare(`
      INSERT INTO inventory_logs (id, product_id, product_name, barcode, change_qty, prev_qty, new_qty, reason, note, reference_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      newId(),
      id,
      existing.name,
      existing.barcode,
      actualChange,
      existing.stock_qty,
      newQty,
      reason === 'restock' ? 'restock' : 'adjustment',
      String(note || (reason === 'restock' ? 'Stock received' : 'Stock count update')).trim(),
      null,
      ts
    );
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  return getProductById(id);
}

function deleteProduct(id) {
  const existing = getProductById(id);
  if (!existing) throw Object.assign(new Error('Product not found'), { status: 404 });
  db.prepare('DELETE FROM products WHERE id = ?').run(id);
  return { deleted: true, id };
}

function nextInvoiceNumber() {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const prefix = `INV-${datePart}-`;
  const row = db.prepare('SELECT COUNT(*) as c FROM sales WHERE invoice_no LIKE ?').get(`${prefix}%`);
  return `${prefix}${String(row.c + 1).padStart(4, '0')}`;
}

// Sales
function createSale(input) {
  const rawItems = Array.isArray(input.items) ? input.items : [];
  if (rawItems.length === 0) {
    throw Object.assign(new Error('Cart is empty'), { status: 400 });
  }

  const discountType = input.discount_type === 'percent' ? 'percent' : 'flat';
  const discountValue = Math.max(0, Number(input.discount_value) || 0);
  const paymentMode = ['Cash', 'UPI / QR', 'Card', 'Credit'].includes(input.payment_mode)
    ? input.payment_mode
    : 'Cash';
  const source = input.source === 'mobile' ? 'mobile' : 'laptop';
  const sessionCode = input.session_code ? String(input.session_code).trim().toUpperCase() : null;
  const customerName = String(input.customer_name || '').trim() || null;
  const customerPhone = String(input.customer_phone || '').trim() || null;

  const ts = nowIso();
  const saleId = newId();
  const invoiceNo = nextInvoiceNumber();

  db.exec('BEGIN;');
  try {
    const resolved = [];
    let subtotal = 0;

    for (const item of rawItems) {
      const qty = Math.floor(Number(item.qty) || 0);
      if (qty <= 0) continue;

      const product = item.product_id ? getProductById(item.product_id) : getProductByBarcode(item.barcode);
      if (!product) {
        throw Object.assign(new Error(`Product not found for item ${item.barcode || item.product_id}`), { status: 400 });
      }
      if (product.stock_qty < qty) {
        throw Object.assign(new Error(`Insufficient stock for "${product.name}" (available: ${product.stock_qty})`), { status: 409 });
      }

      const unitPrice = item.unit_price !== undefined ? round2(Math.max(0, Number(item.unit_price))) : product.sell_price;
      const lineBase = round2(unitPrice * qty);
      subtotal = round2(subtotal + lineBase);
      resolved.push({
        product,
        qty,
        unitPrice,
        lineBase,
        taxRate: Number(product.tax_rate) || 0,
      });
    }

    if (resolved.length === 0) {
      throw Object.assign(new Error('Cart has no valid items'), { status: 400 });
    }

    let discountAmount = 0;
    if (discountType === 'percent') {
      discountAmount = round2(subtotal * Math.min(100, discountValue) / 100);
    } else {
      discountAmount = round2(Math.min(subtotal, discountValue));
    }

    const ratio = subtotal > 0 ? (subtotal - discountAmount) / subtotal : 1;
    let taxTotal = 0;

    const preparedItems = resolved.map((r) => {
      const discountedBase = r.lineBase * ratio;
      const taxAmount = round2(discountedBase * (r.taxRate / 100));
      taxTotal = round2(taxTotal + taxAmount);
      return {
        ...r,
        taxAmount,
        lineTotal: round2(discountedBase + taxAmount),
      };
    });

    const grandTotal = round2(subtotal - discountAmount + taxTotal);

    db.prepare(`
      INSERT INTO sales (id, invoice_no, source, session_code, subtotal, discount_type, discount_value, discount_amount, tax_total, grand_total, payment_mode, status, customer_name, customer_phone, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?, ?)
    `).run(
      saleId, invoiceNo, source, sessionCode,
      subtotal, discountType, discountValue, discountAmount,
      taxTotal, grandTotal, paymentMode, customerName, customerPhone, ts
    );

    const insertItem = db.prepare(`
      INSERT INTO sale_items (id, sale_id, product_id, barcode, product_name, qty, cost_price, unit_price, tax_rate, tax_amount, line_total)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const updateStock = db.prepare('UPDATE products SET stock_qty = ?, updated_at = ? WHERE id = ?');
    const insertLog = db.prepare(`
      INSERT INTO inventory_logs (id, product_id, product_name, barcode, change_qty, prev_qty, new_qty, reason, note, reference_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const item of preparedItems) {
      const p = item.product;
      const prevQty = p.stock_qty;
      const newQty = prevQty - item.qty;
      insertItem.run(
        newId(), saleId, p.id, p.barcode, p.name, item.qty,
        p.cost_price, item.unitPrice, item.taxRate, item.taxAmount, item.lineTotal
      );
      updateStock.run(newQty, ts, p.id);
      insertLog.run(
        newId(), p.id, p.name, p.barcode, -item.qty, prevQty, newQty,
        'sale', `Sold via ${invoiceNo} (${source})`, saleId, ts
      );
    }

    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  return getSaleById(saleId);
}

function getSaleById(id) {
  const sale = db.prepare('SELECT * FROM sales WHERE id = ?').get(id);
  if (!sale) return null;
  sale.items = db.prepare('SELECT * FROM sale_items WHERE sale_id = ?').all(id);
  return sale;
}

function listSales({ limit = 100, q = '' } = {}) {
  let sql = 'SELECT * FROM sales WHERE 1=1';
  const params = [];
  if (q && q.trim()) {
    sql += " AND (LOWER(invoice_no) LIKE ? OR LOWER(COALESCE(customer_name, '')) LIKE ? OR LOWER(COALESCE(payment_mode, '')) LIKE ?)";
    const like = `%${q.trim().toLowerCase()}%`;
    params.push(like, like, like);
  }
  sql += ' ORDER BY created_at DESC LIMIT ?';
  params.push(Math.min(500, Math.max(1, Number(limit) || 100)));
  const sales = db.prepare(sql).all(...params);
  const itemStmt = db.prepare('SELECT COUNT(*) as item_count, COALESCE(SUM(qty), 0) as units FROM sale_items WHERE sale_id = ?');
  return sales.map((s) => {
    const agg = itemStmt.get(s.id);
    return { ...s, item_count: agg.item_count, units: agg.units };
  });
}

function refundSale(id) {
  const sale = getSaleById(id);
  if (!sale) throw Object.assign(new Error('Sale not found'), { status: 404 });
  if (sale.status === 'refunded') throw Object.assign(new Error('Sale is already refunded'), { status: 409 });

  const ts = nowIso();
  db.exec('BEGIN;');
  try {
    db.prepare("UPDATE sales SET status = 'refunded' WHERE id = ?").run(id);
    const updateStock = db.prepare('UPDATE products SET stock_qty = stock_qty + ?, updated_at = ? WHERE id = ?');
    const insertLog = db.prepare(`
      INSERT INTO inventory_logs (id, product_id, product_name, barcode, change_qty, prev_qty, new_qty, reason, note, reference_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const item of sale.items) {
      if (!item.product_id) continue;
      const prod = getProductById(item.product_id);
      if (!prod) continue;
      const prevQty = prod.stock_qty;
      const newQty = prevQty + item.qty;
      updateStock.run(item.qty, ts, prod.id);
      insertLog.run(
        newId(), prod.id, prod.name, prod.barcode, item.qty, prevQty, newQty,
        'refund', `Refunded ${sale.invoice_no}`, sale.id, ts
      );
    }
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  return getSaleById(id);
}

function listLogs({ limit = 150, reason = '' } = {}) {
  let sql = 'SELECT * FROM inventory_logs WHERE 1=1';
  const params = [];
  if (reason && reason !== 'all') {
    sql += ' AND reason = ?';
    params.push(reason);
  }
  sql += ' ORDER BY created_at DESC LIMIT ?';
  params.push(Math.min(500, Math.max(1, Number(limit) || 150)));
  return db.prepare(sql).all(...params);
}

function getDashboardReport() {
  const todayPrefix = new Date().toISOString().slice(0, 10);

  const todayStats = db.prepare(`
    SELECT
      COUNT(*) as invoices,
      COALESCE(SUM(grand_total), 0) as revenue,
      COALESCE(SUM(tax_total), 0) as tax_total,
      COALESCE(SUM(discount_amount), 0) as discount_total
    FROM sales
    WHERE status = 'completed' AND created_at LIKE ?
  `).get(`${todayPrefix}%`);

  const allTimeStats = db.prepare(`
    SELECT
      COUNT(*) as invoices,
      COALESCE(SUM(grand_total), 0) as revenue
    FROM sales
    WHERE status = 'completed'
  `).get();

  const profitToday = db.prepare(`
    SELECT COALESCE(SUM((si.unit_price - si.cost_price) * si.qty), 0) - COALESCE(SUM(s.discount_amount * 0), 0) as gross_profit
    FROM sale_items si
    JOIN sales s ON s.id = si.sale_id
    WHERE s.status = 'completed' AND s.created_at LIKE ?
  `).get(`${todayPrefix}%`);

  const discountToday = todayStats.discount_total || 0;
  const estProfitToday = round2((profitToday.gross_profit || 0) - discountToday);

  const paymentBreakdown = db.prepare(`
    SELECT payment_mode, COUNT(*) as count, ROUND(SUM(grand_total), 2) as total
    FROM sales
    WHERE status = 'completed'
    GROUP BY payment_mode
    ORDER BY total DESC
  `).all();

  const topProducts = db.prepare(`
    SELECT
      si.product_name,
      si.barcode,
      SUM(si.qty) as units_sold,
      ROUND(SUM(si.line_total), 2) as revenue
    FROM sale_items si
    JOIN sales s ON s.id = si.sale_id
    WHERE s.status = 'completed'
    GROUP BY si.barcode, si.product_name
    ORDER BY units_sold DESC
    LIMIT 8
  `).all();

  const lowStockItems = db.prepare(`
    SELECT id, barcode, name, category, stock_qty, reorder_level, unit
    FROM products
    WHERE stock_qty <= reorder_level
    ORDER BY stock_qty ASC, name ASC
  `).all();

  const catalogStats = db.prepare(`
    SELECT
      COUNT(*) as total_products,
      COALESCE(SUM(stock_qty), 0) as total_units,
      ROUND(COALESCE(SUM(stock_qty * cost_price), 0), 2) as inventory_cost_value,
      ROUND(COALESCE(SUM(stock_qty * sell_price), 0), 2) as inventory_retail_value
    FROM products
  `).get();

  return {
    today: {
      invoices: todayStats.invoices,
      revenue: round2(todayStats.revenue),
      tax_total: round2(todayStats.tax_total),
      discount_total: round2(discountToday),
      est_profit: estProfitToday,
    },
    all_time: {
      invoices: allTimeStats.invoices,
      revenue: round2(allTimeStats.revenue),
    },
    catalog: catalogStats,
    payment_breakdown: paymentBreakdown,
    top_products: topProducts,
    low_stock: lowStockItems,
  };
}

// Sessions for phone <-> laptop pairing
function createSession(label = 'Counter 1') {
  let code = generateSessionCode();
  while (db.prepare('SELECT code FROM scan_sessions WHERE code = ?').get(code)) {
    code = generateSessionCode();
  }
  const ts = nowIso();
  db.prepare(`
    INSERT INTO scan_sessions (code, label, is_active, created_at, last_activity)
    VALUES (?, ?, 1, ?, ?)
  `).run(code, String(label || 'Counter 1').trim(), ts, ts);
  return db.prepare('SELECT * FROM scan_sessions WHERE code = ?').get(code);
}

function getSession(code) {
  const clean = String(code || '').trim().toUpperCase();
  if (!clean) return null;
  return db.prepare('SELECT * FROM scan_sessions WHERE code = ? AND is_active = 1').get(clean);
}

function touchSession(code) {
  const clean = String(code || '').trim().toUpperCase();
  db.prepare('UPDATE scan_sessions SET last_activity = ? WHERE code = ?').run(nowIso(), clean);
}

function listCategories() {
  const rows = db.prepare("SELECT DISTINCT category FROM products WHERE category IS NOT NULL AND TRIM(category) != '' ORDER BY category ASC").all();
  return rows.map((r) => r.category);
}

function listBrands() {
  const rows = db.prepare("SELECT DISTINCT brand FROM products WHERE brand IS NOT NULL AND TRIM(brand) != '' ORDER BY brand ASC").all();
  return rows.map((r) => r.brand);
}

function listSubcategories() {
  const rows = db.prepare("SELECT DISTINCT subcategory FROM products WHERE subcategory IS NOT NULL AND TRIM(subcategory) != '' ORDER BY subcategory ASC").all();
  return rows.map((r) => r.subcategory);
}

function bulkImportProducts(rows = [], { updateExisting = true } = {}) {
  const results = { added: 0, updated: 0, skipped: 0, errors: [] };
  if (!Array.isArray(rows)) return results;

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i] || {};
    const name = String(r.name || '').trim();
    const barcode = String(r.barcode || '').trim();
    if (!name && !barcode) {
      results.skipped += 1;
      continue;
    }
    if (!name) {
      results.errors.push(`Row ${i + 2}: missing product name`);
      continue;
    }
    if (!barcode) {
      results.errors.push(`Row ${i + 2} (${name}): missing barcode`);
      continue;
    }
    try {
      const existing = getProductByBarcode(barcode);
      if (existing) {
        if (updateExisting) {
          updateProduct(existing.id, r);
          results.updated += 1;
        } else {
          results.skipped += 1;
        }
      } else {
        createProduct(r);
        results.added += 1;
      }
    } catch (err) {
      results.errors.push(`Row ${i + 2} (${name}): ${err.message}`);
    }
  }
  return results;
}

function checkpointDb() {
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  } catch {
    // Non-fatal if busy
  }
}

module.exports = {
  DB_PATH,
  checkpointDb,
  listProducts,
  getProductById,
  getProductByBarcode,
  createProduct,
  updateProduct,
  adjustStock,
  deleteProduct,
  createSale,
  getSaleById,
  listSales,
  refundSale,
  listLogs,
  getDashboardReport,
  createSession,
  getSession,
  touchSession,
  listCategories,
  listBrands,
  listSubcategories,
  bulkImportProducts,
};
