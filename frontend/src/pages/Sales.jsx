import { useEffect, useState, useMemo } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import {
  Plus,
  Search,
  ShoppingCart,
  Trash2,
  Download,
  Printer,
  MessageSquare,
  IndianRupee,
  Receipt,
  History,
  CheckCircle,
  Clock,
  AlertCircle,
  UserPlus,
  Eye,
  Filter,
  RefreshCw,
  ArrowRight,
  CreditCard,
  ScanLine,
  X
} from 'lucide-react';
import api from '../api';
import { useAuth } from '../context/AuthContext';
import { downloadInvoicePDF, printInvoicePDF, printThermalReceipt, formatCurrency } from '../utils/pdfGenerator';
import InvoiceDetailModal from '../components/InvoiceDetailModal';
import SMSModal from '../components/SMSModal';
import PaymentModal from '../components/PaymentModal';
import ReceiptPromptModal from '../components/ReceiptPromptModal';
import RecordPaymentModal from '../components/RecordPaymentModal';
import BarcodeScannerModal from '../components/BarcodeScannerModal';

export default function Sales() {
  const { hasRole } = useAuth();
  const canDeleteInvoice = hasRole('OWNER', 'MANAGER');
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = searchParams.get('tab') === 'history' ? 'history' : 'pos';

  const handleSwitchTab = (tabName) => {
    if (tabName === 'history') {
      setSearchParams({ tab: 'history' });
    } else {
      setSearchParams({});
    }
  };

  // Master Data
  const [customers, setCustomers] = useState([]);
  const [products, setProducts] = useState([]);
  const [invoices, setInvoices] = useState([]);
  const [businessProfile, setBusinessProfile] = useState({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [successBanner, setSuccessBanner] = useState(null);

  // POS State
  const [selectedCustomerId, setSelectedCustomerId] = useState('');
  const [walkInName, setWalkInName] = useState('');
  const [walkInPhone, setWalkInPhone] = useState('');
  const [cart, setCart] = useState([]);
  const [productSearch, setProductSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('All');
  const [discountType, setDiscountType] = useState('flat'); // 'flat' or 'percent'
  const [discountVal, setDiscountVal] = useState('');
  const [taxRate, setTaxRate] = useState('0'); // 0, 5, 12, 18, 28
  const [taxMode, setTaxMode] = useState('inclusive'); // 'inclusive' (MRP Standard) | 'exclusive' (Add on top)
  const [paymentMethod, setPaymentMethod] = useState('Cash');
  const [amountPaidInput, setAmountPaidInput] = useState('');
  const [boughtOnEmi, setBoughtOnEmi] = useState(false);
  const [emiFinance, setEmiFinance] = useState('IDFC');
  const [emiDownPayment, setEmiDownPayment] = useState('');
  const [emiMonthlyAmount, setEmiMonthlyAmount] = useState('');
  const [emiTenureMonths, setEmiTenureMonths] = useState('');
  const [invoiceNotes, setInvoiceNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [disbursementModal, setDisbursementModal] = useState({
    isOpen: false,
    invoice: null,
    amount: '',
    date: new Date().toISOString().slice(0, 10),
    reference: '',
    notes: '',
    markSettled: true,
    saving: false
  });

  // Quick Customer Creation Modal inside POS
  const [showQuickCustModal, setShowQuickCustModal] = useState(false);
  const [quickCustForm, setQuickCustForm] = useState({ name: '', phone: '', address: '', email: '' });
  const [quickCustLoading, setQuickCustLoading] = useState(false);

  // History Filter State
  const [historySearch, setHistorySearch] = useState('');
  const [historyStatus, setHistoryStatus] = useState('ALL');
  const [historyDateRange, setHistoryDateRange] = useState('ALL'); // ALL, TODAY, 7DAYS, 30DAYS

  // Modals
  const [selectedInvoice, setSelectedInvoice] = useState(null);
  const [smsModalState, setSmsModalState] = useState({ isOpen: false, customer: null, invoice: null });
  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const [receiptPromptModal, setReceiptPromptModal] = useState({ isOpen: false, invoice: null });
  const [recordPaymentModal, setRecordPaymentModal] = useState({ isOpen: false, invoice: null });
  const [showScanner, setShowScanner] = useState(false);
  const [scannerTarget, setScannerTarget] = useState({ type: 'pos' }); // { type: 'pos' } | { type: 'cartItem', index } | { type: 'unlisted' }
  const [scanStatus, setScanStatus] = useState(null);
  const [unlistedModal, setUnlistedModal] = useState({
    isOpen: false,
    productName: '',
    variant: '',
    color: '',
    imei: '',
    unitPrice: '',
    quantity: '1'
  });

  const currency = businessProfile.currency || '₹';
  const isElectronics = Boolean(businessProfile.electronicsSerialMode);

  // Load all master data
  const loadMasterData = async () => {
    setLoading(true);
    try {
      const [custRes, prodRes, invRes, bizRes] = await Promise.all([
        api.get('/customers'),
        api.get('/products'),
        api.get('/sales/invoices'),
        api.get('/business/profile')
      ]);
      setCustomers(custRes.data || []);
      setProducts(prodRes.data || []);
      setInvoices(invRes.data || []);
      setBusinessProfile(bizRes.data || {});
      if (bizRes.data?.invoiceNotes) {
        setInvoiceNotes(bizRes.data.invoiceNotes);
      }
    } catch (err) {
      setError('Could not load billing & inventory data.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadMasterData();
  }, []);

  // Distinct product categories
  const categories = useMemo(() => {
    const set = new Set(products.map((p) => p.category).filter(Boolean));
    return ['All', ...Array.from(set)];
  }, [products]);

  // Filtered products for POS catalog
  const filteredProducts = useMemo(() => {
    return products.filter((p) => {
      const s = productSearch.trim().toLowerCase();
      const matchesCat = selectedCategory === 'All' || p.category === selectedCategory;
      const matchesSearch =
        !s ||
        p.name.toLowerCase().includes(s) ||
        (p.sku && p.sku.toLowerCase().includes(s)) ||
        (p.variant && p.variant.toLowerCase().includes(s)) ||
        (p.color && p.color.toLowerCase().includes(s)) ||
        (Array.isArray(p.serialNumbers) && p.serialNumbers.some((sn) => String(sn).toLowerCase().includes(s)));
      return matchesCat && matchesSearch;
    });
  }, [products, selectedCategory, productSearch]);

  // Add Product to Cart
  const handleAddToCart = (product, scannedImei = '') => {
    if (product.quantity <= 0) {
      alert(`"${product.name}" is currently out of stock!`);
      return false;
    }

    const totalInCartForProduct = cart
      .filter((item) => item.productId === product.id)
      .reduce((sum, item) => sum + Number(item.quantity || 0), 0);

    if (totalInCartForProduct >= product.quantity) {
      alert(`Cannot add more than ${product.quantity} units (available stock).`);
      return false;
    }

    const cleanImei = String(scannedImei || '').trim();
    if (
      cleanImei &&
      cart.some((item) => item.imei && item.imei.trim().toLowerCase() === cleanImei.toLowerCase())
    ) {
      setScanStatus({ type: 'error', text: `IMEI / Serial "${cleanImei}" is already in the current bill.` });
      setTimeout(() => setScanStatus(null), 3500);
      return false;
    }

    if (cleanImei) {
      setCart([
        ...cart,
        {
          productId: product.id,
          productName: product.name,
          variant: product.variant || '',
          color: product.color || '',
          imei: cleanImei,
          sku: product.sku || '',
          unitPrice: Number(product.price),
          quantity: 1,
          maxStock: product.quantity,
          discount: 0,
          total: Number(product.price)
        }
      ]);
      return true;
    }

    const existingIndex = cart.findIndex((item) => item.productId === product.id && !item.imei);
    if (existingIndex > -1) {
      const updated = [...cart];
      updated[existingIndex].quantity += 1;
      updated[existingIndex].total = updated[existingIndex].quantity * updated[existingIndex].unitPrice;
      setCart(updated);
      return true;
    } else {
      setCart([
        ...cart,
        {
          productId: product.id,
          productName: product.name,
          variant: product.variant || '',
          color: product.color || '',
          imei: '',
          sku: product.sku || '',
          unitPrice: Number(product.price),
          quantity: 1,
          maxStock: product.quantity,
          discount: 0,
          total: Number(product.price)
        }
      ]);
      return true;
    }
  };

  const handleUpdateCartImei = (index, nextImei) => {
    setCart((prev) => prev.map((it, idx) => (idx === index ? { ...it, imei: nextImei } : it)));
  };

  const handleAddUnlistedItemSubmit = (e) => {
    e.preventDefault();
    const name = unlistedModal.productName.trim();
    const price = Number(unlistedModal.unitPrice);
    const qty = Math.max(1, Number(unlistedModal.quantity) || 1);
    if (!name || !Number.isFinite(price) || price <= 0) {
      alert('Enter product name and a valid selling price greater than 0.');
      return;
    }
    setCart((prev) => [
      ...prev,
      {
        productId: null,
        productName: name,
        variant: unlistedModal.variant.trim(),
        color: unlistedModal.color.trim(),
        imei: unlistedModal.imei.trim(),
        sku: 'UNLISTED',
        unitPrice: price,
        quantity: qty,
        maxStock: 9999,
        discount: 0,
        total: qty * price
      }
    ]);
    setUnlistedModal({
      isOpen: false,
      productName: '',
      variant: '',
      color: '',
      imei: '',
      unitPrice: '',
      quantity: '1'
    });
    setScanStatus({ type: 'success', text: `Added unlisted item "${name}" to bill.` });
    setTimeout(() => setScanStatus(null), 3000);
  };

  const handleUpdateCartQty = (index, newQty) => {
    const qty = Number(newQty);
    if (qty <= 0) return;
    const item = cart[index];
    if (qty > item.maxStock) {
      alert(`Only ${item.maxStock} units of "${item.productName}" available in stock.`);
      return;
    }
    const updated = [...cart];
    updated[index].quantity = qty;
    updated[index].total = qty * updated[index].unitPrice;
    setCart(updated);
  };

  const handleUpdateCartPrice = (index, newPrice) => {
    const price = Number(newPrice);
    const updated = [...cart];
    updated[index].unitPrice = price;
    updated[index].total = updated[index].quantity * price;
    setCart(updated);
  };

  const handleRemoveFromCart = (index) => {
    setCart(cart.filter((_, i) => i !== index));
  };

  const handleClearCart = () => {
    if (cart.length > 0 && window.confirm('Clear all items from current bill?')) {
      setCart([]);
      setDiscountVal('');
      setAmountPaidInput('');
    }
  };

  // Match scanned IMEI / Serial / SKU / Barcode and attach or open unlisted item entry
  const handleBarcodeScan = (rawCode) => {
    const trimmed = String(rawCode || '').trim();
    const code = trimmed.toLowerCase();
    if (!code) return false;

    if (scannerTarget?.type === 'cartItem' && Number.isInteger(scannerTarget.index)) {
      handleUpdateCartImei(scannerTarget.index, trimmed);
      setScanStatus({ type: 'success', text: `Attached IMEI/Serial "${trimmed}" to bill item.` });
      setTimeout(() => setScanStatus(null), 3000);
      return true;
    }

    if (scannerTarget?.type === 'unlisted') {
      setUnlistedModal((prev) => ({ ...prev, imei: trimmed }));
      return true;
    }

    // 1. Exact IMEI / Serial match inside existing electronics products
    const serialMatch = products.find(
      (p) =>
        Array.isArray(p.serialNumbers) &&
        p.serialNumbers.some((sn) => String(sn).trim().toLowerCase() === code)
    );
    if (serialMatch) {
      const added = handleAddToCart(serialMatch, trimmed);
      if (added) {
        setScanStatus({ type: 'success', text: `Scanned IMEI/SN "${trimmed}" -> added "${serialMatch.name}".` });
        setTimeout(() => setScanStatus(null), 3000);
        return true;
      }
      return false;
    }

    // 2. Match by SKU / ID / Name
    const match = products.find(
      (p) =>
        (p.sku && p.sku.trim().toLowerCase() === code) ||
        (p.id && p.id.toLowerCase() === code) ||
        (p.name && p.name.trim().toLowerCase() === code)
    );
    if (match) {
      const added = handleAddToCart(match);
      if (added) {
        setScanStatus({ type: 'success', text: `Scanned & added "${match.name}" (${match.sku || 'SKU'})` });
        setTimeout(() => setScanStatus(null), 3000);
        return true;
      }
      setScanStatus({ type: 'error', text: `"${match.name}" could not be added (stock limit reached).` });
      setTimeout(() => setScanStatus(null), 3500);
      return false;
    }

    // 3. For Electronics Store: allow adding scanned IMEI even if not in Products
    if (isElectronics) {
      setUnlistedModal({
        isOpen: true,
        productName: '',
        variant: '',
        color: '',
        imei: trimmed,
        unitPrice: '',
        quantity: '1'
      });
      setScanStatus({ type: 'success', text: `IMEI/SN "${trimmed}" not in catalog — enter item details to add directly to bill.` });
      setTimeout(() => setScanStatus(null), 4000);
      return true;
    }

    setProductSearch(trimmed);
    setScanStatus({ type: 'error', text: `No product matched code "${trimmed}" — filtered catalog.` });
    setTimeout(() => setScanStatus(null), 3500);
    return false;
  };

  // Financial calculations
  const rawCartTotal = useMemo(() => {
    return cart.reduce((sum, it) => sum + (Number(it.total) || 0), 0);
  }, [cart]);

  const discountAmount = useMemo(() => {
    const num = Number(discountVal) || 0;
    if (num <= 0) return 0;
    if (discountType === 'percent') {
      return (rawCartTotal * num) / 100;
    }
    return Math.min(num, rawCartTotal);
  }, [rawCartTotal, discountVal, discountType]);

  const postDiscountTotal = Math.max(0, rawCartTotal - discountAmount);
  const rateNum = Number(taxRate) || 0;

  const { subtotal, taxAmount, grandTotal } = useMemo(() => {
    if (taxMode === 'inclusive' && rateNum > 0) {
      // Selling price is inclusive of GST: Grand Total = postDiscountTotal
      const gTotal = postDiscountTotal;
      const baseSub = parseFloat((postDiscountTotal / (1 + rateNum / 100)).toFixed(2));
      const tax = parseFloat((gTotal - baseSub).toFixed(2));
      return { subtotal: baseSub, taxAmount: tax, grandTotal: gTotal };
    } else {
      // Selling price is exclusive of GST: GST added on top
      const baseSub = postDiscountTotal;
      const tax = parseFloat(((postDiscountTotal * rateNum) / 100).toFixed(2));
      const gTotal = parseFloat((baseSub + tax).toFixed(2));
      return { subtotal: baseSub, taxAmount: tax, grandTotal: gTotal };
    }
  }, [postDiscountTotal, rateNum, taxMode]);

  // Set full paid by default when grand total updates if user didn't enter custom (or agreed Down Payment in EMI mode)
  const agreedDownPayment = boughtOnEmi
    ? Math.max(0, Math.min(grandTotal, Number(emiDownPayment) || 0))
    : grandTotal;
  const financedAmount = boughtOnEmi ? Math.max(0, grandTotal - agreedDownPayment) : 0;
  const effectiveAmountPaid = amountPaidInput === ''
    ? agreedDownPayment
    : Math.max(0, Math.min(agreedDownPayment, Number(amountPaidInput) || 0));
  const balanceDue = Math.max(0, agreedDownPayment - effectiveAmountPaid);

  // Quick Customer Creation
  const handleQuickCustomerSubmit = async (e) => {
    e.preventDefault();
    if (!quickCustForm.name || !quickCustForm.phone) return;
    setQuickCustLoading(true);
    try {
      const res = await api.post('/customers', quickCustForm);
      setCustomers([...customers, res.data]);
      setSelectedCustomerId(res.data.id);
      setShowQuickCustModal(false);
      setQuickCustForm({ name: '', phone: '', address: '', email: '' });
    } catch (err) {
      alert(err.response?.data?.message || 'Failed to add customer.');
    } finally {
      setQuickCustLoading(false);
    }
  };

  // Open Payment Gateway Modal
  const handleOpenPaymentGateway = () => {
    if (cart.length === 0) {
      alert('Please add at least one product to the cart.');
      return;
    }
    setShowPaymentModal(true);
  };

  // Submit Invoice / Sale
  const handleConfirmPaymentFromModal = async (paymentDetails = {}) => {
    if (cart.length === 0) return;

    setSubmitting(true);
    setError('');
    setSuccessBanner(null);

    const selectedCust = customers.find((c) => c.id === selectedCustomerId);

    const payload = {
      customerId: selectedCustomerId || 'WALK_IN',
      customerName: selectedCust ? selectedCust.name : (walkInName.trim() || 'Walk-in Customer'),
      customerPhone: selectedCust ? selectedCust.phone : (walkInPhone.trim() || ''),
      customerAddress: selectedCust ? selectedCust.address : '',
      customerGstin: selectedCust ? selectedCust.gstin : '',
      items: cart.map((item) => ({
        productId: item.productId,
        productName: item.productName,
        variant: item.variant || '',
        color: item.color || '',
        imei: item.imei || '',
        sku: item.sku,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        discount: item.discount || 0,
        taxRate: Number(taxRate) || 0,
        total: item.total
      })),
      subtotal,
      discountTotal: discountAmount,
      taxTotal: taxAmount,
      taxRate: Number(taxRate) || 0,
      taxMode,
      grandTotal,
      amountPaid:
        paymentDetails.amountPaid !== undefined
          ? paymentDetails.amountPaid
          : effectiveAmountPaid,
      cashAmount: paymentDetails.cashAmount || 0,
      upiAmount: paymentDetails.upiAmount || 0,
      cardAmount: paymentDetails.cardAmount || 0,
      paymentMethod: paymentDetails.paymentMethod || paymentMethod,
      emi: boughtOnEmi
        ? {
            isEmi: true,
            financeCompany: emiFinance,
            downPayment: agreedDownPayment,
            emiAmount: Math.max(0, Number(emiMonthlyAmount) || 0),
            tenureMonths: Math.max(0, Math.round(Number(emiTenureMonths) || 0))
          }
        : null,
      notes: paymentDetails.notes || invoiceNotes
    };

    try {
      const res = await api.post('/sales/invoice', payload);
      const createdInvoice = res.data;

      // Refresh master data (stock and invoices)
      loadMasterData();

      // Clear cart & close payment gateway
      setCart([]);
      setDiscountVal('');
      setAmountPaidInput('');
      setBoughtOnEmi(false);
      setEmiFinance('IDFC');
      setEmiDownPayment('');
      setEmiMonthlyAmount('');
      setEmiTenureMonths('');
      setSelectedCustomerId('');
      setWalkInName('');
      setWalkInPhone('');
      setShowPaymentModal(false);

      setSuccessBanner({
        invoice: createdInvoice,
        message: `Invoice #${createdInvoice.invoiceNumber} recorded successfully!`
      });

      // Prompt for Receipt Option (Thermal / PDF / SMS / None)
      setReceiptPromptModal({
        isOpen: true,
        invoice: createdInvoice
      });
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to create invoice.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCheckout = (actionAfter = 'thermal') => {
    handleOpenPaymentGateway();
  };

  // Filtered History Invoices
  const filteredInvoices = useMemo(() => {
    return invoices.filter((inv) => {
      // Status filter
      if (historyStatus === 'EMI_PENDING') {
        if (!inv.emi?.isEmi || inv.emi?.disbursed) return false;
      } else if (historyStatus === 'EMI_ALL') {
        if (!inv.emi?.isEmi) return false;
      } else if (historyStatus !== 'ALL') {
        const invStatus = inv.status || (inv.balance <= 0 ? 'PAID' : 'UNPAID');
        if (invStatus.toUpperCase() !== historyStatus.toUpperCase()) return false;
      }

      // Date Range filter
      if (historyDateRange !== 'ALL' && inv.date) {
        const invDate = new Date(inv.date);
        const now = new Date();
        if (historyDateRange === 'TODAY') {
          if (invDate.toDateString() !== now.toDateString()) return false;
        } else if (historyDateRange === '7DAYS') {
          const sevenDaysAgo = new Date(now.setDate(now.getDate() - 7));
          if (invDate < sevenDaysAgo) return false;
        } else if (historyDateRange === '30DAYS') {
          const thirtyDaysAgo = new Date(now.setDate(now.getDate() - 30));
          if (invDate < thirtyDaysAgo) return false;
        }
      }

      // Search filter
      if (historySearch) {
        const s = historySearch.toLowerCase();
        const matchesNo = inv.invoiceNumber?.toLowerCase().includes(s);
        const matchesName = inv.customerName?.toLowerCase().includes(s);
        const matchesPhone = inv.customerPhone?.includes(s);
        return matchesNo || matchesName || matchesPhone;
      }

      return true;
    });
  }, [invoices, historyStatus, historyDateRange, historySearch]);

  // History Statistics
  const historyStats = useMemo(() => {
    const totalBilled = filteredInvoices.reduce((sum, inv) => sum + (Number(inv.grandTotal) || 0), 0);
    const totalPaid = filteredInvoices.reduce((sum, inv) => sum + (Number(inv.amountPaid) || 0), 0);
    const totalPending = filteredInvoices.reduce((sum, inv) => sum + (Number(inv.balance) || 0), 0);
    return { count: filteredInvoices.length, totalBilled, totalPaid, totalPending };
  }, [filteredInvoices]);

  const handleDeleteInvoice = async (invoiceId) => {
    if (!window.confirm('Delete this invoice and restore its stock to inventory?')) return;
    try {
      await api.delete(`/sales/invoice/${invoiceId}`);
      loadMasterData();
    } catch (err) {
      alert(err.response?.data?.message || 'Failed to delete invoice.');
    }
  };

  const handleOpenDisbursementModal = (inv) => {
    const expectedFinanced = Math.max(
      0,
      Number(inv.emi?.financedAmount ?? (Number(inv.grandTotal || 0) - Number(inv.emi?.downPayment || 0)))
    );
    setDisbursementModal({
      isOpen: true,
      invoice: inv,
      amount: String(expectedFinanced || ''),
      date: new Date().toISOString().slice(0, 10),
      reference: '',
      notes: '',
      markSettled: true,
      saving: false
    });
  };

  const handleSaveDisbursement = async (e) => {
    e.preventDefault();
    const inv = disbursementModal.invoice;
    const amt = Number(disbursementModal.amount);
    if (!inv || !amt || amt <= 0) {
      alert('Please enter a valid positive disbursement amount.');
      return;
    }
    setDisbursementModal((prev) => ({ ...prev, saving: true }));
    try {
      await api.put(`/sales/invoice/${inv.id}/disbursement`, {
        amount: amt,
        date: disbursementModal.date,
        reference: disbursementModal.reference.trim(),
        notes: disbursementModal.notes.trim(),
        markSettled: disbursementModal.markSettled
      });
      setDisbursementModal((prev) => ({ ...prev, isOpen: false, invoice: null, saving: false }));
      loadMasterData();
    } catch (err) {
      alert(err.response?.data?.message || 'Failed to record finance disbursement.');
      setDisbursementModal((prev) => ({ ...prev, saving: false }));
    }
  };

  return (
    <div className="page pos-page">
      {/* Top Header */}
      <div className="page-header">
        <div>
          <h2>Billing & Point of Sale (POS)</h2>
          <p className="page-subtitle">Create multi-item bills, generate instant PDF receipts, and view selling history</p>
        </div>

        <div className="tab-navigation-header">
          <button
            className={`tab-pill ${activeTab === 'pos' ? 'active' : ''}`}
            onClick={() => handleSwitchTab('pos')}
          >
            <ShoppingCart size={16} /> New Bill (POS)
          </button>
          <button
            className={`tab-pill ${activeTab === 'history' ? 'active' : ''}`}
            onClick={() => handleSwitchTab('history')}
          >
            <History size={16} /> Selling History ({invoices.length})
          </button>
        </div>
      </div>

      {/* Success Notification Banner */}
      {successBanner && (
        <div className="alert alert-success billing-success-banner">
          <div className="flex-align-gap">
            <CheckCircle size={20} />
            <div>
              <strong>{successBanner.message}</strong>
              <div className="small-text">
                Grand Total: {currency}{successBanner.invoice.grandTotal.toLocaleString('en-IN')} • Paid: {currency}{successBanner.invoice.amountPaid.toLocaleString('en-IN')}
              </div>
            </div>
          </div>
          <div className="banner-actions">
            <button
              className="btn btn-small btn-outline-white"
              onClick={() => downloadInvoicePDF(successBanner.invoice, businessProfile)}
            >
              <Download size={13} /> Re-download PDF
            </button>
            <button
              className="btn btn-small btn-outline-white"
              onClick={() => printInvoicePDF(successBanner.invoice, businessProfile)}
            >
              <Printer size={13} /> Print
            </button>
            <button
              className="btn btn-small btn-outline-white"
              onClick={() => printThermalReceipt(successBanner.invoice, businessProfile)}
            >
              <Receipt size={13} /> Thermal Receipt
            </button>
            <button
              className="btn btn-small btn-sms-light"
              onClick={() =>
                setSmsModalState({
                  isOpen: true,
                  customer: {
                    id: successBanner.invoice.customerId,
                    name: successBanner.invoice.customerName,
                    phone: successBanner.invoice.customerPhone,
                    totalBalance: successBanner.invoice.balance
                  },
                  invoice: successBanner.invoice
                })
              }
            >
              <MessageSquare size={13} /> 1-Click SMS
            </button>
          </div>
        </div>
      )}

      {error && <div className="alert alert-error">{error}</div>}

      {/* TAB 1: POINT OF SALE (POS) BILLING WORKSPACE */}
      {activeTab === 'pos' && (
        <div className="pos-layout">
          {/* Left Column: Product Selection & Catalog */}
          <div className="pos-catalog-panel">
            {/* Customer Selection Card */}
            <div className="pos-customer-card">
              <div className="card-title-row">
                <span className="card-section-title">Customer Information</span>
                <button
                  type="button"
                  className="btn btn-small btn-outline"
                  onClick={() => setShowQuickCustModal(true)}
                >
                  <UserPlus size={13} /> Quick Add Customer
                </button>
              </div>

              <div className="pos-cust-row">
                <select
                  value={selectedCustomerId}
                  onChange={(e) => {
                    setSelectedCustomerId(e.target.value);
                    if (e.target.value) {
                      setWalkInName('');
                      setWalkInPhone('');
                    }
                  }}
                  className="pos-cust-select"
                >
                  <option value="">-- Walk-in / Unregistered Customer --</option>
                  {customers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.phone}) {c.totalBalance > 0 ? `• Due: ${currency}${c.totalBalance}` : ''}
                    </option>
                  ))}
                </select>

                {!selectedCustomerId && (
                  <div className="walk-in-inputs">
                    <input
                      type="text"
                      placeholder="Customer Name (Optional)"
                      value={walkInName}
                      onChange={(e) => setWalkInName(e.target.value)}
                    />
                    <input
                      type="text"
                      placeholder="Phone Number (for SMS receipt)"
                      value={walkInPhone}
                      onChange={(e) => setWalkInPhone(e.target.value)}
                    />
                  </div>
                )}
              </div>
            </div>

            {/* Product Search & Category Filters */}
            <div className="pos-filter-bar">
              <div style={{ display: 'flex', gap: '8px', alignItems: 'center', width: '100%', flexWrap: 'wrap' }}>
                <div className="search-wrap" style={{ flex: '1 1 200px' }}>
                  <Search size={16} className="search-icon" />
                  <input
                    type="text"
                    placeholder={isElectronics ? 'Search product, variant, or USB-scan IMEI/SN + Enter...' : 'Search or USB-scan SKU + Enter...'}
                    value={productSearch}
                    onChange={(e) => setProductSearch(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && productSearch.trim()) {
                        e.preventDefault();
                        const matched = handleBarcodeScan(productSearch);
                        if (matched) setProductSearch('');
                      }
                    }}
                    className="search-input"
                  />
                </div>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => {
                    setScannerTarget({ type: 'pos' });
                    setShowScanner(true);
                  }}
                  title="Open camera barcode / IMEI / QR scanner"
                >
                  <ScanLine size={16} /> {isElectronics ? 'Scan IMEI / SN' : 'Scan'}
                </button>
                {isElectronics && (
                  <button
                    type="button"
                    className="btn btn-outline"
                    onClick={() =>
                      setUnlistedModal({
                        isOpen: true,
                        productName: '',
                        variant: '',
                        color: '',
                        imei: '',
                        unitPrice: '',
                        quantity: '1'
                      })
                    }
                    title="Add unlisted phone/appliance with IMEI or Serial straight to bill"
                  >
                    <Plus size={16} /> Unlisted IMEI
                  </button>
                )}
              </div>

              {scanStatus && (
                <div className={`alert ${scanStatus.type === 'success' ? 'alert-success' : 'alert-warning'}`} style={{ padding: '6px 12px', fontSize: '0.82rem', margin: '8px 0 0 0' }}>
                  {scanStatus.text}
                </div>
              )}

              <div className="pos-category-pills">
                {categories.map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    className={`category-pill ${selectedCategory === cat ? 'active' : ''}`}
                    onClick={() => setSelectedCategory(cat)}
                  >
                    {cat}
                  </button>
                ))}
              </div>
            </div>

            {/* Products Grid */}
            <div className="pos-products-grid">
              {filteredProducts.length === 0 ? (
                <div className="empty-catalog-box">
                  <p className="muted">No matching products found in stock.</p>
                </div>
              ) : (
                filteredProducts.map((p) => {
                  const isLow = !businessProfile.disableLowStockAlerts && p.quantity <= (p.lowStockThreshold || 5);
                  const isOut = p.quantity <= 0;
                  return (
                    <div
                      key={p.id}
                      className={`product-card-pos ${isOut ? 'out-of-stock' : ''}`}
                      onClick={() => !isOut && handleAddToCart(p)}
                    >
                      <div className="product-card-header">
                        <span className="product-category-tag">{p.category || 'General'}</span>
                        <span className={`stock-badge ${isOut ? 'stock-out' : isLow ? 'stock-low' : 'stock-ok'}`}>
                          {p.quantity} {p.unit || 'pcs'}
                        </span>
                      </div>
                      <div className="product-card-name" title={p.name}>
                        {p.name}
                      </div>
                      {isElectronics && (p.variant || p.color) && (
                        <div className="small-text muted" style={{ fontSize: '0.73rem' }}>
                          {[p.variant, p.color].filter(Boolean).join(' • ')}
                        </div>
                      )}
                      <div className="product-card-sku">SKU: {p.sku || '-'}</div>
                      <div className="product-card-footer">
                        <span className="product-card-price">{formatCurrency(p.price, currency)}</span>
                        <button
                          type="button"
                          className="btn-add-cart"
                          disabled={isOut}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleAddToCart(p);
                          }}
                        >
                          <Plus size={14} /> Add
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Right Column: Billing Cart & Checkout Terminal */}
          <div className="pos-cart-panel" id="pos-cart-section">
            <div className="pos-cart-header">
              <div className="flex-align-gap">
                <ShoppingCart size={18} />
                <h3>Current Bill</h3>
                <span className="cart-item-count">{cart.length} items</span>
              </div>
              {cart.length > 0 && (
                <button className="btn-clear-cart" onClick={handleClearCart}>
                  Clear
                </button>
              )}
            </div>

            {/* Cart Items List */}
            <div className="pos-cart-items">
              {cart.length === 0 ? (
                <div className="cart-empty-placeholder">
                  <ShoppingCart size={36} className="empty-cart-icon" />
                  <p>Your cart is empty</p>
                  <span>Click products from the catalog on the left to add items to this bill</span>
                </div>
              ) : (
                <div className="cart-items-table-wrap">
                  <table className="cart-table">
                    <thead>
                      <tr>
                        <th>Item</th>
                        <th>Qty</th>
                        <th>Price</th>
                        <th>Total</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      {cart.map((item, index) => (
                        <tr key={`${item.productId || 'unlisted'}-${index}`}>
                          <td className="cart-item-info">
                            <div className="cart-item-name">{item.productName}</div>
                            {isElectronics && (item.variant || item.color) && (
                              <div className="small-text muted" style={{ fontSize: '0.72rem' }}>
                                {[item.variant, item.color].filter(Boolean).join(' • ')}
                              </div>
                            )}
                            <div className="cart-item-sku">{item.sku}</div>
                            {isElectronics && (
                              <div style={{ display: 'flex', gap: '4px', alignItems: 'center', marginTop: '4px' }}>
                                <input
                                  type="text"
                                  placeholder="IMEI / Serial No."
                                  value={item.imei || ''}
                                  onChange={(e) => handleUpdateCartImei(index, e.target.value)}
                                  style={{
                                    width: '100%',
                                    minWidth: '110px',
                                    fontSize: '0.74rem',
                                    padding: '3px 6px',
                                    border: '1px solid var(--border)',
                                    borderRadius: '5px'
                                  }}
                                />
                                <button
                                  type="button"
                                  className="btn btn-small btn-outline"
                                  style={{ padding: '3px 6px' }}
                                  title="Scan IMEI / Serial for this item"
                                  onClick={() => {
                                    setScannerTarget({ type: 'cartItem', index });
                                    setShowScanner(true);
                                  }}
                                >
                                  <ScanLine size={12} />
                                </button>
                              </div>
                            )}
                          </td>
                          <td>
                            <div className="qty-control">
                              <button
                                type="button"
                                className="qty-btn"
                                onClick={() => handleUpdateCartQty(index, item.quantity - 1)}
                              >
                                -
                              </button>
                              <input
                                type="number"
                                min="1"
                                max={item.maxStock}
                                value={item.quantity}
                                onChange={(e) => handleUpdateCartQty(index, e.target.value)}
                                className="qty-input"
                              />
                              <button
                                type="button"
                                className="qty-btn"
                                onClick={() => handleUpdateCartQty(index, item.quantity + 1)}
                              >
                                +
                              </button>
                            </div>
                          </td>
                          <td>
                            <input
                              type="number"
                              value={item.unitPrice}
                              onChange={(e) => handleUpdateCartPrice(index, e.target.value)}
                              className="cart-price-input"
                              disabled={!canDeleteInvoice && Boolean(item.productId)}
                              title={canDeleteInvoice || !item.productId ? 'Edit unit price' : 'Catalog price locked for Cashiers'}
                            />
                          </td>
                          <td className="cart-item-total">{formatCurrency(item.total, currency)}</td>
                          <td>
                            <button
                              type="button"
                              className="btn-trash-item"
                              onClick={() => handleRemoveFromCart(index)}
                            >
                              <Trash2 size={14} />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Bill Summary & Payment Section */}
            <div className="pos-summary-section">
              {/* Discount & Tax Row */}
              <div className="summary-input-row">
                <div className="input-with-label">
                  <label>Discount</label>
                  <div className="discount-input-group">
                    <input
                      type="number"
                      placeholder="0"
                      value={discountVal}
                      onChange={(e) => setDiscountVal(e.target.value)}
                    />
                    <button
                      type="button"
                      className="discount-toggle-btn"
                      onClick={() => setDiscountType(discountType === 'flat' ? 'percent' : 'flat')}
                    >
                      {discountType === 'flat' ? currency : '%'}
                    </button>
                  </div>
                </div>

                <div className="input-with-label">
                  <label>Tax / GST Rate</label>
                  <select value={taxRate} onChange={(e) => setTaxRate(e.target.value)}>
                    <option value="0">0% (None / Exempt)</option>
                    <option value="5">5% GST</option>
                    <option value="12">12% GST</option>
                    <option value="18">18% GST</option>
                    <option value="28">28% GST</option>
                  </select>
                </div>
              </div>

              {Number(taxRate) > 0 && (
                <div className="input-with-label mt-2">
                  <label>GST Calculation Mode</label>
                  <div className="flex-align-gap" style={{ gap: '6px' }}>
                    <button
                      type="button"
                      className={`btn btn-small ${taxMode === 'inclusive' ? 'btn-primary' : 'btn-outline'}`}
                      onClick={() => setTaxMode('inclusive')}
                      title="Item prices already include GST (MRP Standard)"
                    >
                      Inclusive of GST (MRP)
                    </button>
                    <button
                      type="button"
                      className={`btn btn-small ${taxMode === 'exclusive' ? 'btn-primary' : 'btn-outline'}`}
                      onClick={() => setTaxMode('exclusive')}
                      title="Add GST on top of item prices"
                    >
                      Exclusive (Add on top)
                    </button>
                  </div>
                </div>
              )}

              {/* Summary Calculations */}
              <div className="summary-lines">
                {taxMode === 'inclusive' && Number(taxRate) > 0 ? (
                  <>
                    <div className="summary-line">
                      <span>Gross Total (MRP)</span>
                      <span>{formatCurrency(rawCartTotal, currency)}</span>
                    </div>
                    {discountAmount > 0 && (
                      <div className="summary-line text-success">
                        <span>Discount ({discountType === 'percent' ? `${discountVal}%` : 'Flat'})</span>
                        <span>-{formatCurrency(discountAmount, currency)}</span>
                      </div>
                    )}
                    <div className="summary-line text-secondary">
                      <span>Taxable Subtotal (Base)</span>
                      <span>{formatCurrency(subtotal, currency)}</span>
                    </div>
                    <div className="summary-line text-secondary">
                      <span>GST ({taxRate}% Included)</span>
                      <span>{formatCurrency(taxAmount, currency)}</span>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="summary-line">
                      <span>Subtotal</span>
                      <span>{formatCurrency(subtotal, currency)}</span>
                    </div>
                    {discountAmount > 0 && (
                      <div className="summary-line text-success">
                        <span>Discount ({discountType === 'percent' ? `${discountVal}%` : 'Flat'})</span>
                        <span>-{formatCurrency(discountAmount, currency)}</span>
                      </div>
                    )}
                    {taxAmount > 0 && (
                      <div className="summary-line">
                        <span>Tax / GST ({taxRate}%)</span>
                        <span>+{formatCurrency(taxAmount, currency)}</span>
                      </div>
                    )}
                  </>
                )}
                <div className="summary-line summary-grand-total">
                  <span>Grand Total</span>
                  <span>{formatCurrency(grandTotal, currency)}</span>
                </div>
              </div>

              {/* Bought on EMI Toggle & Finance Details (Electronics Mode Only) */}
              {isElectronics && (
                <div
                  style={{
                    marginTop: '12px',
                    padding: '12px',
                    borderRadius: '10px',
                    border: boughtOnEmi ? '1.5px solid #2563eb' : '1px solid #e2e8f0',
                    background: boughtOnEmi ? '#eff6ff' : '#f8fafc'
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    <label className="form-label m-0" style={{ fontWeight: 700 }}>
                      Bought on EMI / Finance?
                    </label>
                    <div style={{ display: 'flex', gap: '6px' }}>
                      <button
                        type="button"
                        className={`btn btn-sm ${!boughtOnEmi ? 'btn-primary' : 'btn-outline'}`}
                        onClick={() => setBoughtOnEmi(false)}
                      >
                        No
                      </button>
                      <button
                        type="button"
                        className={`btn btn-sm ${boughtOnEmi ? 'btn-primary' : 'btn-outline'}`}
                        onClick={() => setBoughtOnEmi(true)}
                      >
                        Yes (EMI)
                      </button>
                    </div>
                  </div>

                  {boughtOnEmi && (
                    <div style={{ marginTop: '10px', display: 'grid', gap: '10px' }}>
                      <div className="form-grid">
                        <div className="form-group m-0">
                          <label className="form-label">Finance Company *</label>
                          <select value={emiFinance} onChange={(e) => setEmiFinance(e.target.value)}>
                            <option value="IDFC">IDFC</option>
                            <option value="Bajaj">Bajaj</option>
                            <option value="HDB">HDB</option>
                            <option value="Home Credit">Home Credit</option>
                            <option value="Other">Other</option>
                          </select>
                        </div>

                        <div className="form-group m-0">
                          <label className="form-label">Down Payment Now ({currency})</label>
                          <input
                            type="number"
                            min="0"
                            step="any"
                            placeholder="0 (if Zero DP)"
                            value={emiDownPayment}
                            onChange={(e) => setEmiDownPayment(e.target.value)}
                          />
                        </div>
                      </div>

                      <div className="form-grid">
                        <div className="form-group m-0">
                          <label className="form-label">Monthly EMI ({currency})</label>
                          <input
                            type="number"
                            min="0"
                            step="any"
                            placeholder="e.g. 2500"
                            value={emiMonthlyAmount}
                            onChange={(e) => setEmiMonthlyAmount(e.target.value)}
                          />
                        </div>

                        <div className="form-group m-0">
                          <label className="form-label">Months (Tenure)</label>
                          <input
                            type="number"
                            min="1"
                            step="1"
                            placeholder="e.g. 9"
                            value={emiTenureMonths}
                            onChange={(e) => setEmiTenureMonths(e.target.value)}
                          />
                        </div>
                      </div>

                      <div className="small-text" style={{ color: '#1e40af', fontWeight: 600 }}>
                        {emiFinance} EMI
                        {Number(emiMonthlyAmount) > 0 && Number(emiTenureMonths) > 0
                          ? `: ${formatCurrency(emiMonthlyAmount, currency)} × ${Math.round(Number(emiTenureMonths))} months`
                          : ''}
                        {' • '}Financed ({emiFinance}): {formatCurrency(financedAmount, currency)} (no customer due)
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Payment Details */}
              <div className="pos-payment-inputs">
                <div className="form-group">
                  <label className="form-label">{boughtOnEmi ? 'Down Payment Mode' : 'Payment Mode'}</label>
                  <select value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)}>
                    <option value="Cash">Cash</option>
                    <option value="UPI">UPI / QR Code</option>
                    <option value="Card">Credit / Debit Card</option>
                    <option value="Bank Transfer">Bank Transfer</option>
                    <option value="Cheque">Cheque</option>
                    <option value="Credit/Due">Credit / Pay Later</option>
                  </select>
                </div>

                <div className="form-group">
                  <label className="form-label">{boughtOnEmi ? `Down Payment Paid Now (${currency})` : `Amount Paid Now (${currency})`}</label>
                  <input
                    type="number"
                    placeholder={
                      boughtOnEmi
                        ? `Full DP (${currency}${agreedDownPayment.toLocaleString('en-IN')})`
                        : `Full (${currency}${grandTotal.toLocaleString('en-IN')})`
                    }
                    value={amountPaidInput}
                    onChange={(e) => setAmountPaidInput(e.target.value)}
                  />
                </div>
              </div>

              {balanceDue > 0 && (
                <div className="balance-due-pill">
                  <span>{boughtOnEmi ? 'Down Payment Due (Customer):' : 'Pending Balance:'}</span>
                  <strong>{formatCurrency(balanceDue, currency)}</strong>
                </div>
              )}

              {/* Primary Collect Payment Button */}
              <div className="pos-action-primary mt-3">
                <button
                  type="button"
                  className="btn-pos-primary-pay"
                  disabled={submitting || cart.length === 0}
                  onClick={handleOpenPaymentGateway}
                  style={{ width: '100%', padding: '14px', fontSize: '1.02rem', fontWeight: 800 }}
                  title="Open live payment gateway"
                >
                  <CreditCard size={18} />
                  <span>{submitting ? 'Processing Bill...' : `Collect Payment (${formatCurrency(grandTotal, currency)})`}</span>
                </button>
              </div>
            </div>
          </div>

          {/* Quick Floating Bar for small screens / laptops */}
          {cart.length > 0 && (
            <div
              className="mobile-cart-floating-bar"
              onClick={() => {
                document.getElementById('pos-cart-section')?.scrollIntoView({ behavior: 'smooth' });
              }}
            >
              <div className="flex-align-gap">
                <ShoppingCart size={18} />
                <span>
                  <strong>{cart.length} item{cart.length > 1 ? 's' : ''} in Bill</strong> • {formatCurrency(grandTotal, currency)}
                </span>
              </div>
              <span className="btn-floating-checkout">Checkout <ArrowRight size={14} /></span>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: SELLING HISTORY & INVOICE LEDGER */}
      {activeTab === 'history' && (
        <div className="history-section">
          {/* History KPI Cards */}
          <div className="stat-grid mb-4">
            <div className="stat-card">
              <div className="stat-icon stat-icon-primary"><Receipt size={18} /></div>
              <div>
                <div className="stat-label">Total Invoices Filtered</div>
                <div className="stat-value">{historyStats.count}</div>
              </div>
            </div>

            <div className="stat-card">
              <div className="stat-icon stat-icon-primary"><IndianRupee size={18} /></div>
              <div>
                <div className="stat-label">Total Billed Amount</div>
                <div className="stat-value">{formatCurrency(historyStats.totalBilled, currency)}</div>
              </div>
            </div>

            <div className="stat-card">
              <div className="stat-icon stat-icon-primary"><CheckCircle size={18} /></div>
              <div>
                <div className="stat-label">Total Revenue Collected</div>
                <div className="stat-value">{formatCurrency(historyStats.totalPaid, currency)}</div>
              </div>
            </div>

            <div className="stat-card stat-warning">
              <div className="stat-icon stat-icon-warning"><Clock size={18} /></div>
              <div>
                <div className="stat-label">Total Balance Due</div>
                <div className="stat-value">{formatCurrency(historyStats.totalPending, currency)}</div>
              </div>
            </div>
          </div>

          {/* Search & Filter Toolbar */}
          <div className="toolbar">
            <div className="search-wrap">
              <Search size={16} className="search-icon" />
              <input
                type="text"
                placeholder="Search by Invoice #, Customer Name, Phone..."
                value={historySearch}
                onChange={(e) => setHistorySearch(e.target.value)}
                className="search-input"
              />
            </div>

            <div className="filter-group">
              <select value={historyStatus} onChange={(e) => setHistoryStatus(e.target.value)}>
                <option value="ALL">All Payment Statuses</option>
                <option value="PAID">PAID</option>
                <option value="PARTIAL">PARTIAL</option>
                <option value="UNPAID">UNPAID</option>
                {isElectronics && <option value="EMI_PENDING">EMI — Disbursement Pending</option>}
                {isElectronics && <option value="EMI_ALL">All EMI Bills</option>}
              </select>

              <select value={historyDateRange} onChange={(e) => setHistoryDateRange(e.target.value)}>
                <option value="ALL">All Time</option>
                <option value="TODAY">Today Only</option>
                <option value="7DAYS">Last 7 Days</option>
                <option value="30DAYS">Last 30 Days</option>
              </select>

              <button className="btn btn-outline" onClick={loadMasterData} title="Refresh selling records">
                <RefreshCw size={14} /> Refresh
              </button>
            </div>
          </div>

          {/* Invoices Data Table */}
          {loading ? (
            <p>Loading selling history...</p>
          ) : filteredInvoices.length === 0 ? (
            <div className="empty-state-card">
              <p className="muted">No sales invoices match your search filters.</p>
            </div>
          ) : (
            <div className="table-responsive">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Invoice #</th>
                    <th>Date</th>
                    <th>Customer</th>
                    <th>Items</th>
                    <th className="text-right">Grand Total</th>
                    <th className="text-right">Paid</th>
                    <th className="text-right">Balance</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredInvoices.map((inv) => {
                    const status = inv.status || (inv.balance <= 0 ? 'PAID' : 'UNPAID');
                    const itemsSummary = (inv.items || [])
                      .map((it) => `${it.productName} (x${it.quantity})`)
                      .join(', ');

                    return (
                      <tr key={inv.id}>
                        <td>
                          <button
                            type="button"
                            className="link-invoice-btn"
                            onClick={() => setSelectedInvoice(inv)}
                          >
                            #{inv.invoiceNumber || inv.id.slice(0, 8)}
                          </button>
                        </td>
                        <td style={{ whiteSpace: 'nowrap' }}>{new Date(inv.date).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}</td>
                        <td style={{ maxWidth: '150px' }}>
                          <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}><strong>{inv.customerName}</strong></div>
                          {inv.customerPhone && <div className="small-text muted">{inv.customerPhone}</div>}
                        </td>
                        <td className="items-summary-cell" title={itemsSummary}>
                          {itemsSummary || '1 item'}
                        </td>
                        <td className="text-right font-bold" style={{ whiteSpace: 'nowrap' }}>{formatCurrency(inv.grandTotal, currency)}</td>
                        <td className="text-right text-success" style={{ whiteSpace: 'nowrap' }}>{formatCurrency(inv.amountPaid, currency)}</td>
                        <td className="text-right" style={{ whiteSpace: 'nowrap' }}>
                          {inv.balance > 0 ? (
                            <span className="text-danger font-bold">{formatCurrency(inv.balance, currency)}</span>
                          ) : (
                            <span className="text-success">{currency}0.00</span>
                          )}
                        </td>
                        <td>
                          {status === 'PAID' && <span className="badge badge-success">PAID</span>}
                          {status === 'PARTIAL' && <span className="badge badge-warning">PARTIAL</span>}
                          {status === 'UNPAID' && <span className="badge badge-danger">UNPAID</span>}
                          {status === 'PARTIAL_RETURN' && <span className="badge badge-warning">PARTIAL RETURN</span>}
                          {status === 'RETURNED' && <span className="badge badge-info">RETURNED</span>}
                          {inv.emi?.isEmi && (
                            <div style={{ marginTop: '4px' }}>
                              <span
                                className={`badge ${inv.emi.disbursed ? 'badge-info' : 'badge-warning'}`}
                                style={{ fontSize: '0.68rem' }}
                              >
                                EMI • {inv.emi.financeCompany} ({inv.emi.disbursed ? `Disb. ${formatCurrency(inv.emi.disbursementAmount || 0, currency)}` : 'Disb. Pending'})
                              </span>
                            </div>
                          )}
                        </td>
                        <td className="actions-cell">
                          {inv.emi?.isEmi && !inv.emi.disbursed && canDeleteInvoice && (
                            <button
                              type="button"
                              className="btn btn-small btn-secondary"
                              onClick={() => handleOpenDisbursementModal(inv)}
                              title={`Record ${inv.emi.financeCompany} disbursement`}
                            >
                              <CheckCircle size={12} /> Add Disb.
                            </button>
                          )}
                          {inv.balance > 0 && (
                            <button
                              type="button"
                              className="btn btn-small"
                              style={{ background: '#ecfdf5', color: '#059669', borderColor: '#a7f3d0', fontWeight: 700 }}
                              onClick={() => setRecordPaymentModal({ isOpen: true, invoice: inv })}
                              title="Record inward payment towards this invoice"
                            >
                              <IndianRupee size={12} /> Collect Due
                            </button>
                          )}

                          <button
                            type="button"
                            className="btn btn-small btn-outline"
                            onClick={() => setSelectedInvoice(inv)}
                            title="View Full Bill & Payments"
                          >
                            <Eye size={13} /> View
                          </button>

                          <button
                            type="button"
                            className="btn btn-small btn-primary"
                            onClick={() => downloadInvoicePDF(inv, businessProfile)}
                            title="Download PDF Bill"
                          >
                            <Download size={13} /> PDF
                          </button>

                          <button
                            type="button"
                            className="btn btn-small btn-sms"
                            onClick={() =>
                              setSmsModalState({
                                isOpen: true,
                                customer: {
                                  id: inv.customerId,
                                  name: inv.customerName,
                                  phone: inv.customerPhone,
                                  totalBalance: inv.balance
                                },
                                invoice: inv
                              })
                            }
                            title="Send 1-Click SMS"
                          >
                            <MessageSquare size={13} /> SMS
                          </button>

                          {canDeleteInvoice && (
                            <button
                              type="button"
                              className="btn btn-small btn-danger"
                              onClick={() => handleDeleteInvoice(inv.id)}
                              title="Delete / Cancel Invoice"
                            >
                              <Trash2 size={13} />
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Quick Add Customer Modal */}
      {showQuickCustModal && (
        <div className="modal-backdrop" onClick={() => setShowQuickCustModal(false)}>
          <div className="modal-content small-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3>Quick Add Customer</h3>
              <button type="button" className="modal-close-btn" onClick={() => setShowQuickCustModal(false)} aria-label="Close modal">
                <X size={18} />
              </button>
            </div>
            <form onSubmit={handleQuickCustomerSubmit}>
              <div className="modal-body">
                <div className="form-group">
                  <label className="form-label">Customer Name *</label>
                  <input
                    type="text"
                    required
                    value={quickCustForm.name}
                    onChange={(e) => setQuickCustForm({ ...quickCustForm, name: e.target.value })}
                  />
                </div>
                <div className="form-group">
                  <label className="form-label">Phone Number (10 digits) *</label>
                  <input
                    type="text"
                    required
                    value={quickCustForm.phone}
                    onChange={(e) => setQuickCustForm({ ...quickCustForm, phone: e.target.value })}
                  />
                </div>
                <div className="form-group">
                  <label className="form-label">Address (Optional)</label>
                  <input
                    type="text"
                    value={quickCustForm.address}
                    onChange={(e) => setQuickCustForm({ ...quickCustForm, address: e.target.value })}
                  />
                </div>
              </div>
              <div className="modal-footer">
                <button
                  type="button"
                  className="btn btn-outline"
                  onClick={() => setShowQuickCustModal(false)}
                >
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary" disabled={quickCustLoading}>
                  {quickCustLoading ? 'Saving...' : 'Add Customer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Invoice Detail Modal */}
      <InvoiceDetailModal
        isOpen={Boolean(selectedInvoice)}
        onClose={() => setSelectedInvoice(null)}
        invoice={selectedInvoice}
        business={businessProfile}
        onInvoiceUpdated={(updatedInv) => {
          setSelectedInvoice(updatedInv);
          loadMasterData();
        }}
        onOpenSMS={(cust, inv) => {
          setSmsModalState({
            isOpen: true,
            customer: cust,
            invoice: inv
          });
        }}
      />

      {/* 1-Click SMS Modal */}
      <SMSModal
        isOpen={smsModalState.isOpen}
        onClose={() => setSmsModalState({ isOpen: false, customer: null, invoice: null })}
        customer={smsModalState.customer}
        invoice={smsModalState.invoice}
        business={businessProfile}
      />

      {/* POS Payment Gateway Modal */}
      <PaymentModal
        isOpen={showPaymentModal}
        onClose={() => setShowPaymentModal(false)}
        cart={cart}
        customer={{
          name: (customers.find((c) => c.id === selectedCustomerId)?.name) || walkInName.trim() || 'Walk-in Customer',
          phone: (customers.find((c) => c.id === selectedCustomerId)?.phone) || walkInPhone.trim() || ''
        }}
        summary={{
          subtotal,
          discountTotal: discountAmount,
          taxTotal: taxAmount,
          taxRate: Number(taxRate) || 0,
          taxMode,
          grandTotal
        }}
        business={businessProfile}
        paymentMethod={paymentMethod}
        initialAmountPaid={effectiveAmountPaid}
        emiInfo={
          boughtOnEmi
            ? {
                isEmi: true,
                financeCompany: emiFinance,
                downPayment: agreedDownPayment,
                financedAmount,
                emiAmount: Number(emiMonthlyAmount) || 0,
                tenureMonths: Math.round(Number(emiTenureMonths) || 0)
              }
            : null
        }
        onConfirmCheckout={handleConfirmPaymentFromModal}
        submitting={submitting}
      />

      {/* Post-Payment Receipt Selection Modal */}
      <ReceiptPromptModal
        isOpen={receiptPromptModal.isOpen}
        onClose={() => setReceiptPromptModal({ isOpen: false, invoice: null })}
        invoice={receiptPromptModal.invoice}
        business={businessProfile}
        onOpenSmsModal={(inv) => {
          setSmsModalState({
            isOpen: true,
            customer: {
              id: inv.customerId,
              name: inv.customerName,
              phone: inv.customerPhone,
              totalBalance: inv.balance
            },
            invoice: inv
          });
        }}
      />

      {/* Record Invoice Balance Payment Modal */}
      <RecordPaymentModal
        isOpen={recordPaymentModal.isOpen}
        onClose={() => setRecordPaymentModal({ isOpen: false, invoice: null })}
        invoice={recordPaymentModal.invoice}
        business={businessProfile}
        onSuccess={() => {
          loadMasterData();
        }}
      />

      {/* Add Unlisted IMEI / Serial Item Modal (Electronics Mode Only) */}
      {isElectronics && unlistedModal.isOpen && (
        <div className="modal-backdrop" onClick={() => setUnlistedModal((prev) => ({ ...prev, isOpen: false }))}>
          <div className="modal-content small-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div className="flex-align-gap">
                <ScanLine size={18} className="text-primary" />
                <h3>Add Item by IMEI / Serial to Bill</h3>
              </div>
              <button
                type="button"
                className="modal-close-btn"
                onClick={() => setUnlistedModal((prev) => ({ ...prev, isOpen: false }))}
              >
                <X size={18} />
              </button>
            </div>
            <form onSubmit={handleAddUnlistedItemSubmit}>
              <div className="modal-body">
                <div className="form-group">
                  <label className="form-label">IMEI / Serial Number *</label>
                  <div style={{ display: 'flex', gap: '6px' }}>
                    <input
                      type="text"
                      required
                      placeholder="Scan or type IMEI / Serial No."
                      value={unlistedModal.imei}
                      onChange={(e) => setUnlistedModal((prev) => ({ ...prev, imei: e.target.value }))}
                      style={{ flex: 1 }}
                    />
                    <button
                      type="button"
                      className="btn btn-outline"
                      onClick={() => {
                        setScannerTarget({ type: 'unlisted' });
                        setShowScanner(true);
                      }}
                    >
                      <ScanLine size={15} /> Scan
                    </button>
                  </div>
                </div>

                <div className="form-group">
                  <label className="form-label">Product Name *</label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. iPhone 15, Samsung 43in TV, LG AC"
                    value={unlistedModal.productName}
                    onChange={(e) => setUnlistedModal((prev) => ({ ...prev, productName: e.target.value }))}
                  />
                </div>

                <div className="form-grid">
                  <div className="form-group">
                    <label className="form-label">Variant / Spec</label>
                    <input
                      type="text"
                      placeholder="e.g. 128GB, 4K UHD, 1.5 Ton"
                      value={unlistedModal.variant}
                      onChange={(e) => setUnlistedModal((prev) => ({ ...prev, variant: e.target.value }))}
                    />
                  </div>
                  <div className="form-group">
                    <label className="form-label">Color</label>
                    <input
                      type="text"
                      placeholder="e.g. Black, Blue"
                      value={unlistedModal.color}
                      onChange={(e) => setUnlistedModal((prev) => ({ ...prev, color: e.target.value }))}
                    />
                  </div>
                </div>

                <div className="form-grid">
                  <div className="form-group">
                    <label className="form-label">Selling Price ({currency}) *</label>
                    <input
                      type="number"
                      step="any"
                      min="1"
                      required
                      placeholder="0.00"
                      value={unlistedModal.unitPrice}
                      onChange={(e) => setUnlistedModal((prev) => ({ ...prev, unitPrice: e.target.value }))}
                    />
                  </div>
                  <div className="form-group">
                    <label className="form-label">Qty *</label>
                    <input
                      type="number"
                      min="1"
                      required
                      value={unlistedModal.quantity}
                      onChange={(e) => setUnlistedModal((prev) => ({ ...prev, quantity: e.target.value }))}
                    />
                  </div>
                </div>
              </div>
              <div className="modal-footer">
                <button
                  type="button"
                  className="btn btn-outline"
                  onClick={() => setUnlistedModal((prev) => ({ ...prev, isOpen: false }))}
                >
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary">
                  <Plus size={16} /> Add to Bill
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Record EMI Finance Disbursement Modal */}
      {disbursementModal.isOpen && disbursementModal.invoice && (
        <div
          className="modal-backdrop"
          onClick={() => setDisbursementModal((prev) => ({ ...prev, isOpen: false }))}
        >
          <div className="modal-content small-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div className="flex-align-gap">
                <CheckCircle size={18} className="text-primary" />
                <h3>Add {disbursementModal.invoice.emi?.financeCompany} Disbursement</h3>
              </div>
              <button
                type="button"
                className="modal-close-btn"
                onClick={() => setDisbursementModal((prev) => ({ ...prev, isOpen: false }))}
              >
                <X size={18} />
              </button>
            </div>
            <form onSubmit={handleSaveDisbursement}>
              <div className="modal-body">
                <div className="alert alert-info mb-3" style={{ fontSize: '0.82rem', flexDirection: 'column', alignItems: 'flex-start', gap: '3px' }}>
                  <div>
                    <strong>Invoice #{disbursementModal.invoice.invoiceNumber}</strong> &bull; {disbursementModal.invoice.customerName}
                  </div>
                  <div>
                    Total: {formatCurrency(disbursementModal.invoice.grandTotal, currency)} &bull; Down Payment: {formatCurrency(disbursementModal.invoice.emi?.downPayment || 0, currency)} &bull; Expected from Finance: <strong>{formatCurrency(disbursementModal.invoice.emi?.financedAmount ?? Math.max(0, (disbursementModal.invoice.grandTotal || 0) - (disbursementModal.invoice.emi?.downPayment || 0)), currency)}</strong>
                  </div>
                  {disbursementModal.invoice.emi?.emiAmount > 0 && disbursementModal.invoice.emi?.tenureMonths > 0 && (
                    <div>
                      EMI Plan: {formatCurrency(disbursementModal.invoice.emi.emiAmount, currency)} &times; {disbursementModal.invoice.emi.tenureMonths} months
                    </div>
                  )}
                </div>

                <div className="form-group">
                  <label className="form-label">Disbursed Amount Received ({currency}) *</label>
                  <input
                    type="number"
                    step="any"
                    min="1"
                    required
                    value={disbursementModal.amount}
                    onChange={(e) => setDisbursementModal((prev) => ({ ...prev, amount: e.target.value }))}
                  />
                </div>

                <div className="form-grid">
                  <div className="form-group">
                    <label className="form-label">Disbursement Date</label>
                    <input
                      type="date"
                      value={disbursementModal.date}
                      onChange={(e) => setDisbursementModal((prev) => ({ ...prev, date: e.target.value }))}
                    />
                  </div>
                  <div className="form-group">
                    <label className="form-label">UTR / Finance Ref #</label>
                    <input
                      type="text"
                      placeholder="Optional"
                      value={disbursementModal.reference}
                      onChange={(e) => setDisbursementModal((prev) => ({ ...prev, reference: e.target.value }))}
                    />
                  </div>
                </div>

                <div className="form-group">
                  <label className="form-label">Notes (Optional)</label>
                  <input
                    type="text"
                    placeholder="e.g. Processing / dealer deduction if any"
                    value={disbursementModal.notes}
                    onChange={(e) => setDisbursementModal((prev) => ({ ...prev, notes: e.target.value }))}
                  />
                </div>

                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.84rem', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={disbursementModal.markSettled}
                    onChange={(e) => setDisbursementModal((prev) => ({ ...prev, markSettled: e.target.checked }))}
                  />
                  Mark EMI bill as PAID after disbursement
                </label>
              </div>
              <div className="modal-footer">
                <button
                  type="button"
                  className="btn btn-outline"
                  onClick={() => setDisbursementModal((prev) => ({ ...prev, isOpen: false }))}
                >
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary" disabled={disbursementModal.saving}>
                  <Check size={16} /> {disbursementModal.saving ? 'Saving...' : 'Save Disbursement'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Camera / Image Barcode & QR Scanner */}
      <BarcodeScannerModal
        isOpen={showScanner}
        onClose={() => setShowScanner(false)}
        onScan={handleBarcodeScan}
        title={
          scannerTarget?.type === 'cartItem'
            ? 'Scan IMEI / Serial for Bill Item'
            : scannerTarget?.type === 'unlisted'
            ? 'Scan Phone IMEI / Serial'
            : isElectronics
            ? 'POS IMEI / Serial & SKU Scanner'
            : 'POS Barcode & QR Scanner'
        }
        closeOnScan
        allowContinuousToggle={scannerTarget?.type === 'pos'}
      />
    </div>
  );
}
