const express = require('express');
const { v4: uuidv4 } = require('uuid');
const db = require('../db');
const { syncProduct, syncStockLog, deleteFromMySQL } = require('../mysql_sync');
const { requireRole } = require('../middleware/auth');

const router = express.Router();

function sanitizeProductForRole(product, role) {
  if (role === 'CASHIER') {
    const { costPrice, ...rest } = product;
    return rest;
  }
  return product;
}

function actorFromReq(req) {
  return {
    userId: req.user?.userId || null,
    name: req.user?.userName || req.user?.email || 'Owner',
    role: req.user?.role || 'OWNER'
  };
}

function normalizeSerialNumbers(input) {
  if (!Array.isArray(input)) return [];
  const seen = new Set();
  const clean = [];
  for (const raw of input) {
    const val = String(raw || '').trim().slice(0, 64);
    const key = val.toLowerCase();
    if (val && !seen.has(key)) {
      seen.add(key);
      clean.push(val);
    }
  }
  return clean;
}

// Helper to generate SKU if not provided
function generateSKU(name, category) {
  const catCode = (category || 'GEN').substring(0, 3).toUpperCase();
  const nameCode = (name || 'PRD').substring(0, 3).toUpperCase();
  const rand = Math.floor(1000 + Math.random() * 9000);
  return `${catCode}-${nameCode}-${rand}`;
}

// POST /api/products/sync-cloud - refresh products & stockLogs from cloud DB if enabled
router.post('/sync-cloud', requireRole('OWNER', 'MANAGER'), async (req, res) => {
  try {
    if (typeof db.refreshCollectionsFromCloud === 'function' && db.isCloudEnabled?.()) {
      await db.refreshCollectionsFromCloud(['products', 'stockLogs']);
    }
    const products = db.get('products').filter({ businessId: req.user.businessId }).value() || [];
    res.json({ synced: true, count: products.length });
  } catch (err) {
    console.error('[PRODUCTS SYNC ERROR]:', err.message);
    res.status(500).json({ message: 'Failed to sync cloud inventory.' });
  }
});

// GET /api/products (supports ?search=, ?category=, ?lowStockOnly=true)
router.get('/', (req, res) => {
  const { search, category, lowStockOnly } = req.query;
  const businessId = req.user.businessId;
  let products = db.get('products').filter({ businessId }).value() || [];

  if (category && category !== 'All') {
    products = products.filter((p) => p.category?.toLowerCase() === category.toLowerCase());
  }

  if (search) {
    const s = search.toLowerCase();
    products = products.filter(
      (p) =>
        p.name.toLowerCase().includes(s) ||
        (p.sku && p.sku.toLowerCase().includes(s)) ||
        (p.category && p.category.toLowerCase().includes(s)) ||
        (p.variant && p.variant.toLowerCase().includes(s)) ||
        (p.color && p.color.toLowerCase().includes(s)) ||
        (Array.isArray(p.serialNumbers) && p.serialNumbers.some((sn) => String(sn).toLowerCase().includes(s)))
    );
  }

  if (lowStockOnly === 'true') {
    products = products.filter((p) => Number(p.quantity) <= Number(p.lowStockThreshold || 5));
  }

  // Sort by name
  products.sort((a, b) => a.name.localeCompare(b.name));

  res.json(products.map((p) => sanitizeProductForRole(p, req.user.role)));
});

// GET /api/products/expiring - products expired or expiring within N days
router.get('/expiring', (req, res) => {
  const businessId = req.user.businessId;
  const days = Math.max(1, Number(req.query.days) || 30);
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const products = db.get('products').filter({ businessId }).value() || [];
  const results = products
    .filter((p) => p.expiryDate)
    .map((p) => {
      const exp = new Date(p.expiryDate);
      exp.setHours(0, 0, 0, 0);
      const daysToExpiry = Math.ceil((exp.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
      return {
        ...sanitizeProductForRole(p, req.user.role),
        daysToExpiry,
        expiryStatus: daysToExpiry < 0 ? 'EXPIRED' : daysToExpiry <= days ? 'EXPIRING_SOON' : 'OK'
      };
    })
    .filter((p) => p.expiryStatus !== 'OK')
    .sort((a, b) => a.daysToExpiry - b.daysToExpiry);

  res.json(results);
});

// GET /api/products/stock-logs - stock movements audit trail
router.get('/stock-logs', requireRole('OWNER', 'MANAGER'), (req, res) => {
  const businessId = req.user.businessId;
  const logs = db.get('stockLogs').filter({ businessId }).value() || [];
  res.json(logs.sort((a, b) => new Date(b.date) - new Date(a.date)).slice(0, 50));
});

// GET /api/products/:id
router.get('/:id', (req, res) => {
  const businessId = req.user.businessId;
  const product = db.get('products').find({ id: req.params.id, businessId }).value();
  if (!product) return res.status(404).json({ message: 'Product not found.' });
  res.json(sanitizeProductForRole(product, req.user.role));
});

// POST /api/products (OWNER or MANAGER)
router.post('/', requireRole('OWNER', 'MANAGER'), (req, res) => {
  const { name, sku, category, unit, costPrice, price, quantity, lowStockThreshold, batchNo, expiryDate, variant, color, serialNumbers } = req.body;
  if (typeof name !== 'string' || !name.trim() || price === undefined || quantity === undefined) {
    return res.status(400).json({ message: 'Name, price, and quantity are required.' });
  }

  const numPrice = Number(price);
  const cleanSerials = normalizeSerialNumbers(serialNumbers);
  const numQty = quantity !== '' ? Number(quantity) : cleanSerials.length;
  const numCost = costPrice !== undefined && costPrice !== '' ? Number(costPrice) : 0;
  const numThreshold =
    lowStockThreshold !== undefined && lowStockThreshold !== '' ? Number(lowStockThreshold) : 5;

  if (!Number.isFinite(numPrice) || numPrice < 0) {
    return res.status(400).json({ message: 'Price must be a valid non-negative number.' });
  }
  if (!Number.isFinite(numCost) || numCost < 0) {
    return res.status(400).json({ message: 'Cost price must be a valid non-negative number.' });
  }
  if (!Number.isFinite(numQty) || numQty < 0) {
    return res.status(400).json({ message: 'Quantity must be a valid non-negative number.' });
  }
  if (!Number.isFinite(numThreshold) || numThreshold < 0) {
    return res.status(400).json({ message: 'Low stock threshold must be a valid non-negative number.' });
  }

  const businessId = req.user.businessId;
  const newProduct = {
    id: uuidv4(),
    businessId,
    name: name.trim().slice(0, 200),
    variant: variant ? String(variant).trim().slice(0, 100) : '',
    color: color ? String(color).trim().slice(0, 64) : '',
    serialNumbers: cleanSerials,
    sku: sku ? String(sku).trim().toUpperCase().slice(0, 64) : generateSKU(name, category),
    category: category ? String(category).trim().slice(0, 100) : 'General',
    unit: unit ? String(unit).trim().slice(0, 24) : 'pcs',
    costPrice: numCost,
    price: numPrice,
    quantity: numQty,
    lowStockThreshold: numThreshold,
    batchNo: batchNo ? String(batchNo).trim().slice(0, 64) : '',
    expiryDate: expiryDate ? String(expiryDate).trim().slice(0, 32) : null,
    createdAt: new Date().toISOString()
  };

  db.get('products').push(newProduct).write();
  syncProduct(newProduct);

  // Log initial stock creation
  const initLog = {
    id: uuidv4(),
    businessId,
    productId: newProduct.id,
    productName: newProduct.name,
    type: 'INITIAL',
    quantity: Number(quantity),
    previousQuantity: 0,
    newQuantity: Number(quantity),
    reason: 'Initial stock intake',
    createdBy: actorFromReq(req),
    date: new Date().toISOString()
  };
  db.get('stockLogs').push(initLog).write();
  syncStockLog(initLog);

  res.status(201).json(newProduct);
});

// PUT /api/products/:id (OWNER or MANAGER)
router.put('/:id', requireRole('OWNER', 'MANAGER'), (req, res) => {
  const businessId = req.user.businessId;
  const product = db.get('products').find({ id: req.params.id, businessId }).value();
  if (!product) return res.status(404).json({ message: 'Product not found.' });

  const { name, sku, category, unit, costPrice, price, quantity, lowStockThreshold, batchNo, expiryDate, variant, color, serialNumbers } = req.body;

  if (name !== undefined && (typeof name !== 'string' || !name.trim())) {
    return res.status(400).json({ message: 'Product name must be a non-empty string.' });
  }
  const updatedQuantity = quantity !== undefined ? Number(quantity) : product.quantity;
  const updatedPrice = price !== undefined ? Number(price) : product.price;
  const updatedCost = costPrice !== undefined && costPrice !== '' ? Number(costPrice) : (product.costPrice || 0);
  const updatedThreshold =
    lowStockThreshold !== undefined && lowStockThreshold !== '' ? Number(lowStockThreshold) : product.lowStockThreshold;

  if (!Number.isFinite(updatedQuantity) || updatedQuantity < 0) {
    return res.status(400).json({ message: 'Quantity must be a valid non-negative number.' });
  }
  if (!Number.isFinite(updatedPrice) || updatedPrice < 0) {
    return res.status(400).json({ message: 'Price must be a valid non-negative number.' });
  }
  if (!Number.isFinite(updatedCost) || updatedCost < 0) {
    return res.status(400).json({ message: 'Cost price must be a valid non-negative number.' });
  }
  if (!Number.isFinite(updatedThreshold) || updatedThreshold < 0) {
    return res.status(400).json({ message: 'Low stock threshold must be a valid non-negative number.' });
  }

  if (quantity !== undefined && updatedQuantity !== product.quantity) {
    // Log manual adjustment
    const adjLog = {
      id: uuidv4(),
      businessId,
      productId: product.id,
      productName: (typeof name === 'string' && name.trim()) ? name.trim() : product.name,
      type: 'ADJUSTMENT',
      quantity: updatedQuantity - product.quantity,
      previousQuantity: product.quantity,
      newQuantity: updatedQuantity,
      reason: 'Manual stock adjustment',
      createdBy: actorFromReq(req),
      date: new Date().toISOString()
    };
    db.get('stockLogs').push(adjLog).write();
    syncStockLog(adjLog);
  }

  db.get('products')
    .find({ id: req.params.id, businessId })
    .assign({
      name: name !== undefined ? name.trim().slice(0, 200) : product.name,
      variant: variant !== undefined ? String(variant).trim().slice(0, 100) : (product.variant || ''),
      color: color !== undefined ? String(color).trim().slice(0, 64) : (product.color || ''),
      serialNumbers: serialNumbers !== undefined ? normalizeSerialNumbers(serialNumbers) : (product.serialNumbers || []),
      sku: sku !== undefined ? String(sku).trim().toUpperCase().slice(0, 64) : product.sku,
      category: category !== undefined ? String(category).trim().slice(0, 100) : product.category,
      unit: unit !== undefined ? String(unit).trim().slice(0, 24) : (product.unit || 'pcs'),
      costPrice: updatedCost,
      price: updatedPrice,
      quantity: updatedQuantity,
      lowStockThreshold: updatedThreshold,
      batchNo: batchNo !== undefined ? String(batchNo).trim().slice(0, 64) : (product.batchNo || ''),
      expiryDate: expiryDate !== undefined ? (expiryDate ? String(expiryDate).trim().slice(0, 32) : null) : (product.expiryDate || null)
    })
    .write();

  const updatedProduct = db.get('products').find({ id: req.params.id, businessId }).value();
  syncProduct(updatedProduct);
  res.json(updatedProduct);
});

// POST /api/products/:id/serials - scan/add IMEI or serial numbers to existing product and increment stock
router.post('/:id/serials', requireRole('OWNER', 'MANAGER'), (req, res) => {
  const businessId = req.user.businessId;
  const product = db.get('products').find({ id: req.params.id, businessId }).value();
  if (!product) return res.status(404).json({ message: 'Product not found.' });

  const incoming = normalizeSerialNumbers(req.body?.serials || (req.body?.serial ? [req.body.serial] : []));
  if (incoming.length === 0) {
    return res.status(400).json({ message: 'Provide at least one valid IMEI or serial number.' });
  }

  const existingSerials = Array.isArray(product.serialNumbers) ? product.serialNumbers : [];
  const existingSet = new Set(existingSerials.map((s) => String(s).trim().toLowerCase()));

  const added = [];
  const duplicates = [];
  for (const sn of incoming) {
    const key = sn.toLowerCase();
    if (existingSet.has(key)) {
      duplicates.push(sn);
    } else {
      existingSet.add(key);
      added.push(sn);
    }
  }

  if (added.length === 0) {
    return res.status(400).json({ message: `All scanned IMEI/serial numbers are already in stock for "${product.name}".` });
  }

  const mode = req.body?.mode === 'attach' ? 'attach' : 'restock';
  const previousQuantity = Number(product.quantity || 0);
  const updatedSerials = [...existingSerials, ...added];
  const newQuantity = mode === 'attach'
    ? Math.max(previousQuantity, updatedSerials.length)
    : previousQuantity + added.length;
  const addedQty = newQuantity - previousQuantity;

  db.get('products')
    .find({ id: req.params.id, businessId })
    .assign({
      serialNumbers: updatedSerials,
      quantity: newQuantity
    })
    .write();

  const stockLog = {
    id: uuidv4(),
    businessId,
    productId: product.id,
    productName: product.name,
    type: mode === 'attach' && addedQty === 0 ? 'SERIAL_ATTACH' : 'RESTOCK',
    quantity: addedQty,
    previousQuantity,
    newQuantity,
    reason: mode === 'attach'
      ? `Linked ${added.length} IMEI/Serial(s) to stock: ${added.slice(0, 3).join(', ')}${added.length > 3 ? '...' : ''}`
      : `Added ${added.length} IMEI/Serial(s): ${added.slice(0, 3).join(', ')}${added.length > 3 ? '...' : ''}`,
    createdBy: actorFromReq(req),
    date: new Date().toISOString()
  };
  db.get('stockLogs').push(stockLog).write();
  syncStockLog(stockLog);

  const updatedProduct = db.get('products').find({ id: req.params.id, businessId }).value();
  syncProduct(updatedProduct);
  res.json({ product: updatedProduct, added, duplicates });
});

// POST /api/products/:id/restock (OWNER or MANAGER)
router.post('/:id/restock', requireRole('OWNER', 'MANAGER'), (req, res) => {
  const businessId = req.user.businessId;
  const product = db.get('products').find({ id: req.params.id, businessId }).value();
  if (!product) return res.status(404).json({ message: 'Product not found.' });

  const { quantity, notes, supplier } = req.body;
  const addQty = Number(quantity);
  if (!addQty || addQty <= 0) {
    return res.status(400).json({ message: 'Provide a positive quantity to restock.' });
  }

  const previousQuantity = product.quantity;
  const newQuantity = previousQuantity + addQty;

  db.get('products')
    .find({ id: req.params.id, businessId })
    .assign({ quantity: newQuantity })
    .write();

  const restockLog = {
    id: uuidv4(),
    businessId,
    productId: product.id,
    productName: product.name,
    type: 'RESTOCK',
    quantity: addQty,
    previousQuantity,
    newQuantity,
    reason: notes || (supplier ? `Restock from ${supplier}` : 'Stock replenishment'),
    createdBy: actorFromReq(req),
    date: new Date().toISOString()
  };
  db.get('stockLogs').push(restockLog).write();
  syncStockLog(restockLog);

  const updatedProduct = db.get('products').find({ id: req.params.id, businessId }).value();
  syncProduct(updatedProduct);
  res.json(updatedProduct);
});

// DELETE /api/products/:id (OWNER or MANAGER)
router.delete('/:id', requireRole('OWNER', 'MANAGER'), (req, res) => {
  const businessId = req.user.businessId;
  const product = db.get('products').find({ id: req.params.id, businessId }).value();
  if (!product) return res.status(404).json({ message: 'Product not found.' });

  db.get('products').remove({ id: req.params.id, businessId }).write();
  deleteFromMySQL('products', req.params.id);
  res.json({ message: 'Product deleted successfully.' });
});

module.exports = router;
