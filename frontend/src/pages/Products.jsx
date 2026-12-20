import { useEffect, useState, useMemo } from 'react';
import {
  Plus,
  X,
  RefreshCcw,
  Trash2,
  Check,
  Search,
  AlertTriangle,
  Package,
  ArrowDownRight,
  ArrowUpRight,
  Clock,
  Layers,
  IndianRupee,
  Pencil,
  ScanLine,
  QrCode,
  Download
} from 'lucide-react';
import QRCode from 'qrcode';
import api from '../api';
import { useAuth } from '../context/AuthContext';
import { formatCurrency } from '../utils/pdfGenerator';
import BarcodeScannerModal from '../components/BarcodeScannerModal';

const emptyForm = {
  name: '',
  variant: '',
  color: '',
  serialNumbers: [],
  sku: '',
  category: '',
  unit: 'pcs',
  costPrice: '',
  price: '',
  quantity: '',
  lowStockThreshold: '5',
  batchNo: '',
  expiryDate: ''
};

export default function Products() {
  const { hasRole } = useAuth();
  const canManageStock = hasRole('OWNER', 'MANAGER');
  const [products, setProducts] = useState([]);
  const [stockLogs, setStockLogs] = useState([]);
  const [businessProfile, setBusinessProfile] = useState({});
  const [loading, setLoading] = useState(true);
  const [lowStockOnly, setLowStockOnly] = useState(false);
  const [expiringOnly, setExpiringOnly] = useState(false);
  const [search, setSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('All');
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState(emptyForm);
  const [activeTab, setActiveTab] = useState('inventory'); // 'inventory' | 'logs'

  // Restock Modal
  const [restockProduct, setRestockProduct] = useState(null);
  const [restockQty, setRestockQty] = useState('');
  const [restockSupplier, setRestockSupplier] = useState('');
  const [restockNotes, setRestockNotes] = useState('');
  const [restocking, setRestocking] = useState(false);

  const [error, setError] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [showScanner, setShowScanner] = useState(false);
  const [scannerTarget, setScannerTarget] = useState('lookup'); // 'lookup' | 'form' | 'intake'
  const [formSerialInput, setFormSerialInput] = useState('');
  const [intakeModal, setIntakeModal] = useState({
    isOpen: false,
    productId: '',
    serialInput: '',
    serials: [],
    mode: 'attach',
    saving: false
  });
  const [labelModal, setLabelModal] = useState(null); // { product, qrUrl }

  const currency = businessProfile.currency || '₹';
  const isElectronics = Boolean(businessProfile.electronicsSerialMode);
  const hideLowStockAlerts = Boolean(businessProfile.disableLowStockAlerts);

  const loadProductsAndLogs = async () => {
    setLoading(true);
    try {
      if (canManageStock) {
        await api.post('/products/sync-cloud').catch(() => {});
      }
      const [prodRes, logsRes, bizRes] = await Promise.all([
        api.get('/products'),
        canManageStock ? api.get('/products/stock-logs') : Promise.resolve({ data: [] }),
        api.get('/business/profile')
      ]);
      setProducts(prodRes.data || []);
      setStockLogs(logsRes.data || []);
      setBusinessProfile(bizRes.data || {});
    } catch (err) {
      setError('Could not load inventory records.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadProductsAndLogs();
  }, []);

  // Category list
  const categories = useMemo(() => {
    const set = new Set(products.map((p) => p.category).filter(Boolean));
    return ['All', ...Array.from(set)];
  }, [products]);

  // Low stock products
  const lowStockItems = useMemo(() => {
    if (hideLowStockAlerts) return [];
    return products.filter((p) => Number(p.quantity) <= Number(p.lowStockThreshold || 5));
  }, [products, hideLowStockAlerts]);

  // Helper to check expiry status
  const getExpiryInfo = (prod) => {
    if (!prod?.expiryDate) return null;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const exp = new Date(prod.expiryDate);
    exp.setHours(0, 0, 0, 0);
    const days = Math.ceil((exp.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
    if (days < 0) return { days, status: 'EXPIRED', label: `Expired ${Math.abs(days)}d ago` };
    if (days <= 30) return { days, status: 'EXPIRING_SOON', label: days === 0 ? 'Expires today' : `Expires in ${days}d` };
    return { days, status: 'OK', label: null };
  };

  const expiringItems = useMemo(() => {
    return products.filter((p) => {
      const info = getExpiryInfo(p);
      return info && info.status !== 'OK';
    });
  }, [products]);

  // Total inventory valuation
  const inventoryStats = useMemo(() => {
    const totalQty = products.reduce((sum, p) => sum + Number(p.quantity || 0), 0);
    const totalValue = products.reduce((sum, p) => sum + (Number(p.quantity || 0) * Number(p.price || 0)), 0);
    const lowCount = lowStockItems.length;
    const outCount = products.filter((p) => Number(p.quantity) === 0).length;
    return { totalQty, totalValue, lowCount, outCount };
  }, [products, lowStockItems]);

  // Filtered Products
  const filteredProducts = useMemo(() => {
    return products.filter((p) => {
      if (!hideLowStockAlerts && lowStockOnly && Number(p.quantity) > Number(p.lowStockThreshold || 5)) {
        return false;
      }
      if (expiringOnly) {
        const info = getExpiryInfo(p);
        if (!info || info.status === 'OK') return false;
      }
      if (selectedCategory !== 'All' && p.category !== selectedCategory) {
        return false;
      }
      if (search) {
        const s = search.toLowerCase();
        const matchesName = p.name.toLowerCase().includes(s);
        const matchesSku = p.sku && p.sku.toLowerCase().includes(s);
        const matchesCat = p.category && p.category.toLowerCase().includes(s);
        const matchesVariant = p.variant && p.variant.toLowerCase().includes(s);
        const matchesColor = p.color && p.color.toLowerCase().includes(s);
        const matchesSerial =
          Array.isArray(p.serialNumbers) &&
          p.serialNumbers.some((sn) => String(sn).toLowerCase().includes(s));
        return matchesName || matchesSku || matchesCat || matchesVariant || matchesColor || matchesSerial;
      }
      return true;
    });
  }, [products, lowStockOnly, expiringOnly, selectedCategory, search]);

  const openAddForm = () => {
    setForm(emptyForm);
    setFormSerialInput('');
    setEditingId(null);
    setShowForm(true);
  };

  const openEditForm = (prod) => {
    setForm({
      name: prod.name,
      variant: prod.variant || '',
      color: prod.color || '',
      serialNumbers: Array.isArray(prod.serialNumbers) ? prod.serialNumbers : [],
      sku: prod.sku || '',
      category: prod.category || '',
      unit: prod.unit || 'pcs',
      costPrice: prod.costPrice !== undefined ? String(prod.costPrice) : '',
      price: String(prod.price),
      quantity: String(prod.quantity),
      lowStockThreshold: String(prod.lowStockThreshold || 5),
      batchNo: prod.batchNo || '',
      expiryDate: prod.expiryDate ? prod.expiryDate.slice(0, 10) : ''
    });
    setFormSerialInput('');
    setEditingId(prod.id);
    setShowForm(true);
  };

  const addSerialToForm = (rawCode) => {
    const code = String(rawCode || '').trim();
    if (!code) return;
    setForm((prev) => {
      const existing = Array.isArray(prev.serialNumbers) ? prev.serialNumbers : [];
      if (existing.some((s) => s.toLowerCase() === code.toLowerCase())) {
        return prev;
      }
      const nextSerials = [...existing, code];
      const prevQtyNum = Number(prev.quantity);
      const shouldSyncQty = prev.quantity === '' || prevQtyNum === 0 || prevQtyNum === existing.length;
      return {
        ...prev,
        serialNumbers: nextSerials,
        quantity: shouldSyncQty ? String(nextSerials.length) : prev.quantity
      };
    });
  };

  const removeSerialFromForm = (idx) => {
    setForm((prev) => {
      const existing = Array.isArray(prev.serialNumbers) ? prev.serialNumbers : [];
      const nextSerials = existing.filter((_, i) => i !== idx);
      const prevQtyNum = Number(prev.quantity);
      const shouldSyncQty = prevQtyNum === existing.length;
      return {
        ...prev,
        serialNumbers: nextSerials,
        quantity: shouldSyncQty ? String(nextSerials.length) : prev.quantity
      };
    });
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setSuccessMsg('');
    try {
      if (editingId) {
        await api.put(`/products/${editingId}`, form);
        setSuccessMsg(`Product "${form.name}" updated successfully!`);
      } else {
        await api.post('/products', form);
        setSuccessMsg(`Product "${form.name}" added to inventory!`);
      }
      setShowForm(false);
      setForm(emptyForm);
      loadProductsAndLogs();
      setTimeout(() => setSuccessMsg(''), 3000);
    } catch (err) {
      setError(err.response?.data?.message || 'Something went wrong.');
    }
  };

  const handleRestockSubmit = async (e) => {
    e.preventDefault();
    if (!restockQty || Number(restockQty) <= 0 || !restockProduct) return;
    setRestocking(true);
    setError('');

    try {
      await api.post(`/products/${restockProduct.id}/restock`, {
        quantity: Number(restockQty),
        supplier: restockSupplier,
        notes: restockNotes
      });
      setRestockProduct(null);
      setRestockQty('');
      setRestockSupplier('');
      setRestockNotes('');
      setSuccessMsg(`Restocked +${restockQty} units of ${restockProduct.name}!`);
      loadProductsAndLogs();
      setTimeout(() => setSuccessMsg(''), 3000);
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to restock product.');
    } finally {
      setRestocking(false);
    }
  };

  const handleDelete = async (id, name) => {
    if (!window.confirm(`Delete "${name}" from inventory?`)) return;
    try {
      await api.delete(`/products/${id}`);
      loadProductsAndLogs();
    } catch (err) {
      alert(err.response?.data?.message || 'Failed to delete product.');
    }
  };

  const handleOpenLabel = async (prod) => {
    const code = prod.sku || prod.id;
    try {
      const qrUrl = await QRCode.toDataURL(code, { width: 260, margin: 2, errorCorrectionLevel: 'M' });
      setLabelModal({ product: prod, code, qrUrl });
    } catch {
      setError('Failed to generate SKU QR label.');
    }
  };

  const handleInventoryScan = (rawCode) => {
    const code = String(rawCode || '').trim();
    if (!code) return;

    if (scannerTarget === 'form') {
      addSerialToForm(code);
      return;
    }

    if (scannerTarget === 'intake') {
      setIntakeModal((prev) => {
        if (prev.serials.some((s) => s.toLowerCase() === code.toLowerCase())) {
          return prev;
        }
        return { ...prev, serials: [...prev.serials, code] };
      });
      return;
    }

    const lower = code.toLowerCase();
    setSearch(code);
    setActiveTab('inventory');
    const matched = products.find(
      (p) =>
        (p.sku && p.sku.trim().toLowerCase() === lower) ||
        (p.id && p.id.toLowerCase() === lower) ||
        (Array.isArray(p.serialNumbers) && p.serialNumbers.some((sn) => String(sn).trim().toLowerCase() === lower))
    );
    if (matched) {
      setError('');
      setSuccessMsg(`Found "${matched.name}" (SKU: ${matched.sku || '-'}) — ${matched.quantity} ${matched.unit || 'pcs'} in stock.`);
      setTimeout(() => setSuccessMsg(''), 4000);
    } else {
      setSuccessMsg('');
      setError(`No product matched code "${code}" — filtered inventory list.`);
    }
  };

  const getDefaultIntakeMode = (prod) => {
    if (!prod) return 'restock';
    const qty = Number(prod.quantity || 0);
    const serialCount = Array.isArray(prod.serialNumbers) ? prod.serialNumbers.length : 0;
    return qty > serialCount ? 'attach' : 'restock';
  };

  const handleOpenIntakeModal = () => {
    setError('');
    const pendingProd = products.find(
      (p) => Number(p.quantity || 0) > (Array.isArray(p.serialNumbers) ? p.serialNumbers.length : 0)
    ) || products[0];
    setIntakeModal({
      isOpen: true,
      productId: pendingProd?.id || '',
      serialInput: '',
      serials: [],
      mode: getDefaultIntakeMode(pendingProd),
      saving: false
    });
  };

  const handleSaveIntakeSerials = async (e) => {
    e.preventDefault();
    if (!intakeModal.productId || intakeModal.serials.length === 0) {
      setError('Select a product and scan at least one IMEI / Serial number.');
      return;
    }
    setIntakeModal((prev) => ({ ...prev, saving: true }));
    setError('');
    try {
      const res = await api.post(`/products/${intakeModal.productId}/serials`, {
        serials: intakeModal.serials,
        mode: intakeModal.mode
      });
      const addedCount = res.data?.added?.length || intakeModal.serials.length;
      const prodName = res.data?.product?.name || 'Product';
      const actionVerb = intakeModal.mode === 'attach' ? 'Linked' : 'Added';
      setIntakeModal({ isOpen: false, productId: '', serialInput: '', serials: [], mode: 'attach', saving: false });
      setSuccessMsg(`${actionVerb} ${addedCount} IMEI/Serial unit(s) for "${prodName}".`);
      loadProductsAndLogs();
      setTimeout(() => setSuccessMsg(''), 4000);
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to save scanned IMEI/Serial numbers.');
      setIntakeModal((prev) => ({ ...prev, saving: false }));
    }
  };

  return (
    <div className="page">
      {/* Top Header */}
      <div className="page-header">
        <div>
          <h2>Stock & Inventory Management</h2>
          <p className="page-subtitle">Track real-time stock levels, receive low stock alerts, and manage product catalog</p>
        </div>
        <div className="header-actions">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              setScannerTarget('lookup');
              setShowScanner(true);
            }}
          >
            <ScanLine size={16} /> {isElectronics ? 'Scan IMEI / SKU' : 'Scan SKU'}
          </button>
          {isElectronics && canManageStock && (
            <button type="button" className="btn btn-outline" onClick={handleOpenIntakeModal}>
              <ScanLine size={16} /> Select Product &amp; Scan IMEI
            </button>
          )}
          {canManageStock && (
            <button className="btn btn-primary" onClick={openAddForm}>
              <Plus size={16} /> Add Product
            </button>
          )}
        </div>
      </div>

      {/* Inventory KPI Summary Cards */}
      <div className="stat-grid mb-4">
        <div className="stat-card">
          <div className="stat-icon stat-icon-primary"><Package size={18} /></div>
          <div>
            <div className="stat-label">Total Unique Products</div>
            <div className="stat-value">{products.length}</div>
          </div>
        </div>

        <div className="stat-card">
          <div className="stat-icon stat-icon-primary"><Layers size={18} /></div>
          <div>
            <div className="stat-label">Total Units in Stock</div>
            <div className="stat-value">{inventoryStats.totalQty.toLocaleString('en-IN')}</div>
          </div>
        </div>

        <div className="stat-card">
          <div className="stat-icon stat-icon-primary"><IndianRupee size={18} /></div>
          <div>
            <div className="stat-label">Total Stock Retail Value</div>
            <div className="stat-value">{formatCurrency(inventoryStats.totalValue, currency)}</div>
          </div>
        </div>

        <div className={`stat-card ${(hideLowStockAlerts ? inventoryStats.outCount : inventoryStats.lowCount) > 0 ? 'stat-danger' : ''}`}>
          <div className={`stat-icon ${(hideLowStockAlerts ? inventoryStats.outCount : inventoryStats.lowCount) > 0 ? 'stat-icon-danger' : 'stat-icon-primary'}`}>
            <AlertTriangle size={18} />
          </div>
          <div>
            <div className="stat-label">{hideLowStockAlerts ? 'Out of Stock Items' : 'Low / Out of Stock Items'}</div>
            <div className="stat-value">{hideLowStockAlerts ? inventoryStats.outCount : inventoryStats.lowCount}</div>
          </div>
        </div>
      </div>

      {/* Low Stock Alert Banner */}
      {lowStockItems.length > 0 && (
        <div className="alert alert-warning low-stock-alert-banner">
          <div className="flex-align-gap">
            <AlertTriangle size={20} className="warning-icon" />
            <div>
              <strong>Low Stock Alert: {lowStockItems.length} {lowStockItems.length === 1 ? 'product needs' : 'products need'} replenishment!</strong>
              <div className="low-stock-preview-list">
                {lowStockItems.slice(0, 4).map((p) => (
                  <span key={p.id} className="low-stock-item-pill">
                    {p.name}: <strong>{p.quantity} left</strong> (Alert level: {p.lowStockThreshold})
                  </span>
                ))}
                {lowStockItems.length > 4 && <span>+{lowStockItems.length - 4} more</span>}
              </div>
            </div>
          </div>
          <button
            type="button"
            className="btn btn-small btn-warning-dark"
            onClick={() => setLowStockOnly(true)}
          >
            Filter Low Stock Items
          </button>
        </div>
      )}

      {/* Expiring / Expired Stock Alert Banner */}
      {expiringItems.length > 0 && (
        <div className="alert alert-danger low-stock-alert-banner" style={{ marginBottom: 14 }}>
          <div className="flex-align-gap">
            <Clock size={20} />
            <div>
              <strong>Batch Expiry Alert: {expiringItems.length} {expiringItems.length === 1 ? 'item is' : 'items are'} expired or expiring within 30 days!</strong>
              <div className="low-stock-preview-list">
                {expiringItems.slice(0, 4).map((p) => {
                  const info = getExpiryInfo(p);
                  return (
                    <span key={p.id} className="low-stock-item-pill">
                      {p.name}: <strong>{info?.label}</strong>
                    </span>
                  );
                })}
                {expiringItems.length > 4 && <span>+{expiringItems.length - 4} more</span>}
              </div>
            </div>
          </div>
          <button
            type="button"
            className="btn btn-small btn-danger"
            onClick={() => setExpiringOnly(true)}
          >
            Filter Expiring Items
          </button>
        </div>
      )}

      {successMsg && <div className="alert alert-success">{successMsg}</div>}
      {error && <div className="alert alert-error">{error}</div>}

      {/* Tabs */}
      <div className="tab-navigation">
        <button
          className={`tab-btn ${activeTab === 'inventory' ? 'active' : ''}`}
          onClick={() => setActiveTab('inventory')}
        >
          <Package size={16} /> Inventory Catalog ({products.length})
        </button>
        {canManageStock && (
          <button
            className={`tab-btn ${activeTab === 'logs' ? 'active' : ''}`}
            onClick={() => setActiveTab('logs')}
          >
            <Clock size={16} /> Stock Movement Logs ({stockLogs.length})
          </button>
        )}
      </div>

      {activeTab === 'inventory' && (
        <>
          {/* Toolbar */}
          <div className="toolbar">
            <div className="search-wrap">
              <Search size={16} className="search-icon" />
              <input
                type="text"
                placeholder="Search by product name, SKU, or category..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="search-input"
              />
            </div>

            <div className="filter-group">
              <select value={selectedCategory} onChange={(e) => setSelectedCategory(e.target.value)}>
                {categories.map((c) => (
                  <option key={c} value={c}>{c === 'All' ? 'All Categories' : c}</option>
                ))}
              </select>

              {!hideLowStockAlerts && (
                <label className="checkbox-label">
                  <input
                    type="checkbox"
                    checked={lowStockOnly}
                    onChange={(e) => setLowStockOnly(e.target.checked)}
                  />
                  Show Low Stock Only
                </label>
              )}

              <label className="checkbox-label">
                <input
                  type="checkbox"
                  checked={expiringOnly}
                  onChange={(e) => setExpiringOnly(e.target.checked)}
                />
                Expiring / Expired ({expiringItems.length})
              </label>
            </div>
          </div>

          {/* New / Edit Product Form Drawer/Inline */}
          {showForm && (
            <form className="inline-form" onSubmit={handleSubmit}>
              <div className="form-header-row">
                <h3>{editingId ? 'Edit Product' : 'Add New Product to Inventory'}</h3>
                <button type="button" className="btn-close-form" onClick={() => setShowForm(false)}>
                  <X size={16} />
                </button>
              </div>

              <div className="form-grid">
                <div className="form-group">
                  <label className="form-label">Product Name *</label>
                  <input
                    placeholder={isElectronics ? 'e.g. Samsung Galaxy S24, LG 4K TV' : 'e.g. Wireless Mouse, Cotton T-Shirt'}
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                    required
                  />
                </div>

                {isElectronics && (
                  <>
                    <div className="form-group">
                      <label className="form-label">Variant / Spec (Optional)</label>
                      <input
                        placeholder="e.g. 8GB / 128GB, 55 inch 4K, 1.5 Ton"
                        value={form.variant || ''}
                        onChange={(e) => setForm({ ...form, variant: e.target.value })}
                      />
                    </div>

                    <div className="form-group">
                      <label className="form-label">Color / Finish (Optional)</label>
                      <input
                        placeholder="e.g. Titanium Black, Silver, Blue"
                        value={form.color || ''}
                        onChange={(e) => setForm({ ...form, color: e.target.value })}
                      />
                    </div>
                  </>
                )}

                <div className="form-group">
                  <label className="form-label">SKU / Item Code</label>
                  <input
                    placeholder="e.g. ELEC-MOU-1001 (Auto-generated if empty)"
                    value={form.sku}
                    onChange={(e) => setForm({ ...form, sku: e.target.value })}
                  />
                </div>

                <div className="form-group">
                  <label className="form-label">Category</label>
                  <input
                    placeholder="e.g. Electronics, Clothing, Groceries"
                    value={form.category}
                    onChange={(e) => setForm({ ...form, category: e.target.value })}
                  />
                </div>

                <div className="form-group">
                  <label className="form-label">Unit of Measurement</label>
                  <select
                    value={form.unit}
                    onChange={(e) => setForm({ ...form, unit: e.target.value })}
                  >
                    <option value="pcs">Pieces (pcs)</option>
                    <option value="kg">Kilograms (kg)</option>
                    <option value="box">Box (box)</option>
                    <option value="pkt">Packet (pkt)</option>
                    <option value="meter">Meters (m)</option>
                    <option value="ltr">Liters (ltr)</option>
                    <option value="pair">Pair (pair)</option>
                    <option value="set">Set (set)</option>
                  </select>
                </div>

                <div className="form-group">
                  <label className="form-label">Selling Price ({currency}) *</label>
                  <input
                    type="number"
                    step="any"
                    placeholder="0.00"
                    value={form.price}
                    onChange={(e) => setForm({ ...form, price: e.target.value })}
                    required
                  />
                </div>

                <div className="form-group">
                  <label className="form-label">Cost / Purchase Price ({currency})</label>
                  <input
                    type="number"
                    step="any"
                    placeholder="0.00"
                    value={form.costPrice}
                    onChange={(e) => setForm({ ...form, costPrice: e.target.value })}
                  />
                </div>

                <div className="form-group">
                  <label className="form-label">Current Stock Quantity *</label>
                  <input
                    type="number"
                    placeholder="0"
                    value={form.quantity}
                    onChange={(e) => setForm({ ...form, quantity: e.target.value })}
                    required
                  />
                </div>

                {!hideLowStockAlerts && (
                  <div className="form-group">
                    <label className="form-label">Low Stock Alert Level</label>
                    <input
                      type="number"
                      placeholder="5"
                      value={form.lowStockThreshold}
                      onChange={(e) => setForm({ ...form, lowStockThreshold: e.target.value })}
                    />
                  </div>
                )}

                <div className="form-group">
                  <label className="form-label">Batch / Lot Number (Optional)</label>
                  <input
                    type="text"
                    placeholder="e.g. BATCH-2026-A"
                    value={form.batchNo || ''}
                    onChange={(e) => setForm({ ...form, batchNo: e.target.value })}
                  />
                </div>

                <div className="form-group">
                  <label className="form-label">Expiry Date (Optional)</label>
                  <input
                    type="date"
                    value={form.expiryDate || ''}
                    onChange={(e) => setForm({ ...form, expiryDate: e.target.value })}
                  />
                </div>

                {isElectronics && (
                  <div className="form-group full-width">
                    <label className="form-label">IMEI / Serial Numbers in Stock ({(form.serialNumbers || []).length})</label>
                    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                      <input
                        type="text"
                        placeholder="Scan or type IMEI / Serial No. and press Enter..."
                        value={formSerialInput}
                        onChange={(e) => setFormSerialInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && formSerialInput.trim()) {
                            e.preventDefault();
                            addSerialToForm(formSerialInput);
                            setFormSerialInput('');
                          }
                        }}
                        style={{ flex: '1 1 200px' }}
                      />
                      <button
                        type="button"
                        className="btn btn-outline"
                        onClick={() => {
                          if (formSerialInput.trim()) {
                            addSerialToForm(formSerialInput);
                            setFormSerialInput('');
                          }
                        }}
                      >
                        Add IMEI
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={() => {
                          setScannerTarget('form');
                          setShowScanner(true);
                        }}
                      >
                        <ScanLine size={15} /> Scan IMEI
                      </button>
                    </div>
                    {Array.isArray(form.serialNumbers) && form.serialNumbers.length > 0 && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '8px' }}>
                        {form.serialNumbers.map((sn, idx) => (
                          <span
                            key={`${sn}-${idx}`}
                            className="sku-tag"
                            style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '4px 8px' }}
                          >
                            {sn}
                            <button
                              type="button"
                              onClick={() => removeSerialFromForm(idx)}
                              style={{ border: 'none', background: 'transparent', cursor: 'pointer', padding: 0, color: '#64748b', display: 'inline-flex' }}
                              title="Remove IMEI"
                            >
                              <X size={12} />
                            </button>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="form-actions mt-3">
                <button type="submit" className="btn btn-primary">
                  <Check size={16} /> {editingId ? 'Save Product Changes' : 'Create Product'}
                </button>
                <button
                  type="button"
                  className="btn btn-outline"
                  onClick={() => setShowForm(false)}
                >
                  Cancel
                </button>
              </div>
            </form>
          )}

          {/* Products Table */}
          {loading ? (
            <p>Loading products...</p>
          ) : filteredProducts.length === 0 ? (
            <div className="empty-state-card">
              <p className="muted">No products found. Click "+ Add Product" to add items.</p>
            </div>
          ) : (
            <div className="table-responsive">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Product Name</th>
                    <th>SKU</th>
                    <th>Category</th>
                    <th className="text-right">Unit Price</th>
                    <th className="text-center">Stock Level</th>
                    {!hideLowStockAlerts && <th className="text-center">Alert Limit</th>}
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredProducts.map((p) => {
                    const isOut = p.quantity <= 0;
                    const isLow = !hideLowStockAlerts && p.quantity <= (p.lowStockThreshold || 5);
                    return (
                      <tr key={p.id}>
                        <td>
                          <strong>{p.name}</strong>
                          <span className="unit-label muted"> ({p.unit || 'pcs'})</span>
                          {isElectronics && (p.variant || p.color) && (
                            <div className="customer-tag-note">
                              {[p.variant, p.color].filter(Boolean).join(' • ')}
                            </div>
                          )}
                          {isElectronics && Array.isArray(p.serialNumbers) && p.serialNumbers.length > 0 && (
                            <div className="customer-tag-note" title={p.serialNumbers.join(', ')}>
                              {p.serialNumbers.length}/{p.quantity || p.serialNumbers.length} IMEI/SN linked ({p.serialNumbers.slice(0, 2).join(', ')}{p.serialNumbers.length > 2 ? '...' : ''})
                            </div>
                          )}
                          {isElectronics && Number(p.quantity || 0) > (Array.isArray(p.serialNumbers) ? p.serialNumbers.length : 0) && (
                            <div className="customer-tag-note" style={{ color: '#b45309' }}>
                              {Number(p.quantity) - (Array.isArray(p.serialNumbers) ? p.serialNumbers.length : 0)} IMEI/SN pending scan
                            </div>
                          )}
                          {(p.batchNo || p.expiryDate) && (
                            <div className="customer-tag-note">
                              {p.batchNo ? `Batch: ${p.batchNo}` : ''}
                              {p.batchNo && p.expiryDate ? ' • ' : ''}
                              {p.expiryDate ? `Exp: ${new Date(p.expiryDate).toLocaleDateString('en-IN')}` : ''}
                              {(() => {
                                const info = getExpiryInfo(p);
                                if (!info || info.status === 'OK') return null;
                                return (
                                  <span
                                    className={`badge ${info.status === 'EXPIRED' ? 'badge-danger' : 'badge-warning'}`}
                                    style={{ marginLeft: 6, fontSize: '0.68rem' }}
                                  >
                                    {info.label}
                                  </span>
                                );
                              })()}
                            </div>
                          )}
                        </td>
                        <td><span className="sku-tag">{p.sku || '-'}</span></td>
                        <td><span className="product-category-tag">{p.category || 'General'}</span></td>
                        <td className="text-right font-bold">{formatCurrency(p.price, currency)}</td>
                        <td className="text-center">
                          {isOut ? (
                            <span className="badge badge-danger">OUT OF STOCK (0)</span>
                          ) : isLow ? (
                            <span className="badge badge-warning">
                              <AlertTriangle size={12} /> {p.quantity} {p.unit || 'pcs'} (LOW)
                            </span>
                          ) : (
                            <span className="badge badge-success">
                              {p.quantity} {p.unit || 'pcs'}
                            </span>
                          )}
                        </td>
                        {!hideLowStockAlerts && (
                          <td className="text-center muted">{p.lowStockThreshold || 5} {p.unit || 'pcs'}</td>
                        )}
                        <td className="actions-cell">
                          <button
                            type="button"
                            className="btn btn-small btn-outline"
                            onClick={() => handleOpenLabel(p)}
                            title="Generate scannable SKU QR sticker"
                          >
                            <QrCode size={13} /> QR
                          </button>
                          {canManageStock ? (
                            <>
                              <button
                                type="button"
                                className="btn btn-small btn-secondary"
                                onClick={() => {
                                  setRestockProduct(p);
                                  setRestockQty('10');
                                }}
                                title="Restock units"
                              >
                                <RefreshCcw size={13} /> Restock
                              </button>

                              <button
                                type="button"
                                className="btn btn-small"
                                onClick={() => openEditForm(p)}
                                title="Edit product"
                              >
                                <Pencil size={13} /> Edit
                              </button>

                              <button
                                type="button"
                                className="btn btn-small btn-danger"
                                onClick={() => handleDelete(p.id, p.name)}
                                title="Delete product"
                              >
                                <Trash2 size={13} />
                              </button>
                            </>
                          ) : (
                            <span className="muted small-text">View Only</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {/* TAB 2: STOCK MOVEMENT LOGS */}
      {activeTab === 'logs' && (
        <div className="table-responsive">
          <table className="data-table">
            <thead>
              <tr>
                <th>Date & Time</th>
                <th>Product</th>
                <th>Type</th>
                <th className="text-center">Quantity</th>
                <th className="text-center">Balance Stock</th>
                <th>Reason / Invoice</th>
              </tr>
            </thead>
            <tbody>
              {stockLogs.map((log) => (
                <tr key={log.id}>
                  <td>{new Date(log.date).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</td>
                  <td><strong>{log.productName}</strong></td>
                  <td>
                    {log.type === 'SALE' && (
                      <span className="badge badge-danger">
                        <ArrowDownRight size={11} /> SALE DEDUCTION
                      </span>
                    )}
                    {log.type === 'RESTOCK' && (
                      <span className="badge badge-success">
                        <ArrowUpRight size={11} /> RESTOCK INTAKE
                      </span>
                    )}
                    {log.type === 'INITIAL' && (
                      <span className="badge badge-primary">INITIAL STOCK</span>
                    )}
                    {log.type === 'ADJUSTMENT' && (
                      <span className="badge badge-warning">MANUAL ADJUSTMENT</span>
                    )}
                    {log.type === 'RESTORE' && (
                      <span className="badge badge-success">INVOICE RESTORE</span>
                    )}
                    {log.type === 'RETURN' && (
                      <span className="badge badge-info">SALES RETURN</span>
                    )}
                    {log.type === 'SERIAL_ATTACH' && (
                      <span className="badge badge-primary">IMEI LINKED</span>
                    )}
                  </td>
                  <td className={`text-center font-bold ${log.quantity < 0 ? 'text-danger' : 'text-success'}`}>
                    {log.quantity > 0 ? `+${log.quantity}` : log.quantity}
                  </td>
                  <td className="text-center">{log.newQuantity ?? '-'}</td>
                  <td className="muted">{log.reason || '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Restock Modal */}
      {restockProduct && (
        <div className="modal-backdrop" onClick={() => setRestockProduct(null)}>
          <div className="modal-content small-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div className="flex-align-gap">
                <RefreshCcw size={18} className="text-primary" />
                <h3>Restock Inventory: {restockProduct.name}</h3>
              </div>
              <button className="modal-close-btn" onClick={() => setRestockProduct(null)}>
                <X size={18} />
              </button>
            </div>
            <form onSubmit={handleRestockSubmit}>
              <div className="modal-body">
                <p className="modal-subtitle mb-3">
                  Current Stock: <strong>{restockProduct.quantity} {restockProduct.unit || 'pcs'}</strong>
                </p>

                <div className="form-group">
                  <label className="form-label">Quantity to Add *</label>
                  <input
                    type="number"
                    min="1"
                    placeholder="Enter units to add"
                    value={restockQty}
                    onChange={(e) => setRestockQty(e.target.value)}
                    required
                  />
                </div>

                <div className="form-group">
                  <label className="form-label">Supplier / Source (Optional)</label>
                  <input
                    type="text"
                    placeholder="e.g. ABC Wholesale Distributors"
                    value={restockSupplier}
                    onChange={(e) => setRestockSupplier(e.target.value)}
                  />
                </div>

                <div className="form-group">
                  <label className="form-label">Notes / Remarks</label>
                  <input
                    type="text"
                    placeholder="e.g. Batch #458, Received in good condition"
                    value={restockNotes}
                    onChange={(e) => setRestockNotes(e.target.value)}
                  />
                </div>
              </div>

              <div className="modal-footer">
                <button
                  type="button"
                  className="btn btn-outline"
                  onClick={() => setRestockProduct(null)}
                >
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary" disabled={restocking}>
                  <Check size={16} /> {restocking ? 'Adding Stock...' : 'Confirm Restock'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* SKU QR Label Modal */}
      {labelModal && (
        <div className="modal-backdrop" onClick={() => setLabelModal(null)}>
          <div className="modal-content small-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div className="flex-align-gap">
                <QrCode size={18} className="text-primary" />
                <h3>SKU Label: {labelModal.product.name}</h3>
              </div>
              <button className="modal-close-btn" onClick={() => setLabelModal(null)}>
                <X size={18} />
              </button>
            </div>
            <div className="modal-body" style={{ textAlign: 'center', padding: 24 }}>
              <div style={{ display: 'inline-block', padding: 16, border: '1.5px dashed #cbd5e1', borderRadius: 12, background: '#fff' }}>
                <img src={labelModal.qrUrl} alt={labelModal.code} style={{ width: 200, height: 200 }} />
                <div style={{ fontWeight: 800, marginTop: 8 }}>{labelModal.product.name}</div>
                <div className="sku-tag" style={{ display: 'inline-block', marginTop: 4 }}>{labelModal.code}</div>
                <div style={{ fontWeight: 700, color: '#059669', marginTop: 6 }}>{formatCurrency(labelModal.product.price, currency)}</div>
              </div>
              <p className="muted small-text mt-3">
                Scan this QR code in POS &amp; Billing using your camera or download the PNG to test image-file scanning.
              </p>
            </div>
            <div className="modal-footer">
              <button type="button" className="btn btn-outline" onClick={() => setLabelModal(null)}>
                Close
              </button>
              <a
                href={labelModal.qrUrl}
                download={`SKU-${labelModal.code}.png`}
                className="btn btn-primary"
              >
                <Download size={15} /> Download PNG
              </a>
            </div>
          </div>
        </div>
      )}

      {/* Select Product & Scan IMEI Modal (Electronics Mode Only) */}
      {isElectronics && intakeModal.isOpen && (
        <div className="modal-backdrop" onClick={() => setIntakeModal((prev) => ({ ...prev, isOpen: false }))}>
          <div className="modal-content" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div className="flex-align-gap">
                <ScanLine size={18} className="text-primary" />
                <h3>Select Product &amp; Scan IMEI / Serial</h3>
              </div>
              <button
                type="button"
                className="modal-close-btn"
                onClick={() => setIntakeModal((prev) => ({ ...prev, isOpen: false }))}
              >
                <X size={18} />
              </button>
            </div>
            <form onSubmit={handleSaveIntakeSerials}>
              <div className="modal-body">
                <div className="form-group">
                  <label className="form-label">Select Existing Product *</label>
                  <select
                    value={intakeModal.productId}
                    onChange={(e) => {
                      const selectedId = e.target.value;
                      const prod = products.find((p) => p.id === selectedId);
                      setIntakeModal((prev) => ({
                        ...prev,
                        productId: selectedId,
                        mode: getDefaultIntakeMode(prod)
                      }));
                    }}
                    required
                  >
                    <option value="">-- Choose Product --</option>
                    {[...products]
                      .sort((a, b) => {
                        const pendingA = Math.max(0, Number(a.quantity || 0) - (Array.isArray(a.serialNumbers) ? a.serialNumbers.length : 0));
                        const pendingB = Math.max(0, Number(b.quantity || 0) - (Array.isArray(b.serialNumbers) ? b.serialNumbers.length : 0));
                        if (pendingA > 0 && pendingB === 0) return -1;
                        if (pendingA === 0 && pendingB > 0) return 1;
                        return pendingB - pendingA;
                      })
                      .map((p) => {
                        const linked = Array.isArray(p.serialNumbers) ? p.serialNumbers.length : 0;
                        const pending = Math.max(0, Number(p.quantity || 0) - linked);
                        return (
                          <option key={p.id} value={p.id}>
                            {pending > 0 ? `[${pending} pending] ` : ''}{p.name}{p.variant || p.color ? ` (${[p.variant, p.color].filter(Boolean).join(', ')})` : ''} — Stock: {p.quantity}
                          </option>
                        );
                      })}
                  </select>
                </div>

                {(() => {
                  const selectedProd = products.find((p) => p.id === intakeModal.productId);
                  if (!selectedProd) return null;
                  const linked = Array.isArray(selectedProd.serialNumbers) ? selectedProd.serialNumbers.length : 0;
                  const totalStock = Number(selectedProd.quantity || 0);
                  const pending = Math.max(0, totalStock - linked);
                  return (
                    <div className="form-group">
                      <div className="small-text muted mb-2">
                        Current Stock: <strong>{totalStock}</strong> pcs &bull; Linked IMEIs: <strong>{linked}</strong>
                        {pending > 0 && (
                          <> &bull; <strong style={{ color: '#b45309' }}>{pending} IMEI pending scan</strong></>
                        )}
                      </div>
                      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className={`btn btn-sm ${intakeModal.mode === 'attach' ? 'btn-primary' : 'btn-outline'}`}
                          onClick={() => setIntakeModal((prev) => ({ ...prev, mode: 'attach' }))}
                        >
                          Link IMEIs to Existing Stock (keep Qty)
                        </button>
                        <button
                          type="button"
                          className={`btn btn-sm ${intakeModal.mode === 'restock' ? 'btn-primary' : 'btn-outline'}`}
                          onClick={() => setIntakeModal((prev) => ({ ...prev, mode: 'restock' }))}
                        >
                          New Stock Arrival (+1 Qty per IMEI)
                        </button>
                      </div>
                    </div>
                  );
                })()}

                <div className="form-group">
                  <label className="form-label">Scan or Enter IMEI / Serial Numbers</label>
                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                    <input
                      type="text"
                      placeholder="Scan with USB scanner or type IMEI + Enter..."
                      value={intakeModal.serialInput}
                      onChange={(e) => setIntakeModal((prev) => ({ ...prev, serialInput: e.target.value }))}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && intakeModal.serialInput.trim()) {
                          e.preventDefault();
                          const code = intakeModal.serialInput.trim();
                          setIntakeModal((prev) => ({
                            ...prev,
                            serialInput: '',
                            serials: prev.serials.some((s) => s.toLowerCase() === code.toLowerCase())
                              ? prev.serials
                              : [...prev.serials, code]
                          }));
                        }
                      }}
                      style={{ flex: '1 1 200px' }}
                    />
                    <button
                      type="button"
                      className="btn btn-outline"
                      onClick={() => {
                        const code = intakeModal.serialInput.trim();
                        if (!code) return;
                        setIntakeModal((prev) => ({
                          ...prev,
                          serialInput: '',
                          serials: prev.serials.some((s) => s.toLowerCase() === code.toLowerCase())
                            ? prev.serials
                            : [...prev.serials, code]
                        }));
                      }}
                    >
                      Add
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => {
                        setScannerTarget('intake');
                        setShowScanner(true);
                      }}
                    >
                      <ScanLine size={15} /> Open Camera
                    </button>
                  </div>
                </div>

                {intakeModal.serials.length > 0 && (
                  <div>
                    <div className="small-text muted mb-2">
                      Ready to add <strong>{intakeModal.serials.length}</strong> unit(s):
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                      {intakeModal.serials.map((sn, idx) => (
                        <span
                          key={`${sn}-${idx}`}
                          className="sku-tag"
                          style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '4px 8px' }}
                        >
                          {sn}
                          <button
                            type="button"
                            onClick={() =>
                              setIntakeModal((prev) => ({
                                ...prev,
                                serials: prev.serials.filter((_, i) => i !== idx)
                              }))
                            }
                            style={{ border: 'none', background: 'transparent', cursor: 'pointer', padding: 0, color: '#64748b', display: 'inline-flex' }}
                          >
                            <X size={12} />
                          </button>
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
              <div className="modal-footer">
                <button
                  type="button"
                  className="btn btn-outline"
                  onClick={() => setIntakeModal((prev) => ({ ...prev, isOpen: false }))}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={intakeModal.saving || !intakeModal.productId || intakeModal.serials.length === 0}
                >
                  <Check size={16} />
                  {intakeModal.saving ? 'Saving...' : `Save IMEIs & Add Stock (+${intakeModal.serials.length})`}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Inventory Camera / Image Barcode Scanner */}
      <BarcodeScannerModal
        isOpen={showScanner}
        onClose={() => setShowScanner(false)}
        onScan={handleInventoryScan}
        title={
          scannerTarget === 'form' || scannerTarget === 'intake'
            ? 'Scan Phone IMEI / Product Serial'
            : 'Lookup Product by IMEI / Barcode / QR'
        }
        closeOnScan={scannerTarget === 'lookup'}
      />
    </div>
  );
}
