import { useState } from 'react';
import {
  X,
  Download,
  Printer,
  MessageSquare,
  IndianRupee,
  Calendar,
  User,
  CreditCard,
  CheckCircle,
  Clock,
  AlertCircle,
  Link2,
  Copy,
  Check,
  ExternalLink,
  RefreshCw,
  RotateCcw
} from 'lucide-react';
import { downloadInvoicePDF, printInvoicePDF, printThermalReceipt, formatCurrency } from '../utils/pdfGenerator';
import api from '../api';
import { useAuth } from '../context/AuthContext';

export default function InvoiceDetailModal({
  isOpen,
  onClose,
  invoice,
  business = {},
  onInvoiceUpdated,
  onOpenSMS
}) {
  if (!isOpen || !invoice) return null;

  const { hasRole } = useAuth();
  const canProcessReturn = hasRole('OWNER', 'MANAGER');
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState('Cash');
  const [payNotes, setPayNotes] = useState('');
  const [paying, setPaying] = useState(false);
  const [showPayForm, setShowPayForm] = useState(false);
  const [error, setError] = useState('');
  const [paymentLink, setPaymentLink] = useState(null);
  const [generatingLink, setGeneratingLink] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);

  // Sales Return / Credit Note state
  const [showReturnForm, setShowReturnForm] = useState(false);
  const [returnQuantities, setReturnQuantities] = useState({});
  const [returnReason, setReturnReason] = useState('Customer returned item');
  const [refundMethod, setRefundMethod] = useState('Cash');
  const [returning, setReturning] = useState(false);

  // EMI Disbursement state
  const [showDisbForm, setShowDisbForm] = useState(false);
  const [disbAmount, setDisbAmount] = useState('');
  const [disbDate, setDisbDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [disbRef, setDisbRef] = useState('');
  const [disbNotes, setDisbNotes] = useState('');
  const [disbSettled, setDisbSettled] = useState(true);
  const [disbSaving, setDisbSaving] = useState(false);

  const currency = business.currency || '₹';

  // Compute remaining returnable quantity for each invoice item
  const alreadyReturnedMap = {};
  (invoice.returns || []).forEach((ret) => {
    (ret.items || []).forEach((it) => {
      const k = it.productId || `name:${(it.productName || '').toLowerCase()}`;
      alreadyReturnedMap[k] = (alreadyReturnedMap[k] || 0) + Number(it.quantity || 0);
    });
  });

  const returnableItems = (invoice.items || []).map((it, idx) => {
    const k = it.productId || `name:${(it.productName || '').toLowerCase()}`;
    const already = alreadyReturnedMap[k] || 0;
    const remaining = Math.max(0, Number(it.quantity || 0) - already);
    return { ...it, key: `${k}-${idx}`, remaining };
  });
  const hasReturnableItems = returnableItems.some((it) => it.remaining > 0);

  const handleOpenReturnForm = () => {
    const initial = {};
    returnableItems.forEach((it) => {
      initial[it.key] = 0;
    });
    setReturnQuantities(initial);
    setReturnReason('Customer returned item');
    setRefundMethod('Cash');
    setShowReturnForm(true);
    setError('');
  };

  const handleProcessReturn = async (e) => {
    e.preventDefault();
    const itemsToReturn = returnableItems
      .map((it) => ({
        productId: it.productId,
        productName: it.productName,
        quantity: Number(returnQuantities[it.key] || 0)
      }))
      .filter((it) => it.quantity > 0);

    if (itemsToReturn.length === 0) {
      setError('Select at least 1 unit to return.');
      return;
    }

    setReturning(true);
    setError('');
    try {
      const res = await api.post(`/sales/invoice/${invoice.id}/return`, {
        items: itemsToReturn,
        reason: returnReason.trim() || 'Customer return',
        refundMethod
      });
      setShowReturnForm(false);
      if (onInvoiceUpdated && res.data?.invoice) {
        onInvoiceUpdated(res.data.invoice);
      }
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to process sales return.');
    } finally {
      setReturning(false);
    }
  };

  const handleGeneratePaymentLink = async () => {
    setGeneratingLink(true);
    setError('');
    try {
      const res = await api.post('/payments/link', { invoiceId: invoice.id });
      setPaymentLink(res.data);
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to generate payment link.');
    } finally {
      setGeneratingLink(false);
    }
  };

  const handleCopyPaymentLink = () => {
    if (!paymentLink?.paymentUrl) return;
    navigator.clipboard.writeText(paymentLink.paymentUrl);
    setLinkCopied(true);
    setTimeout(() => setLinkCopied(false), 2000);
  };

  const handleRefreshInvoiceStatus = async () => {
    try {
      const res = await api.get(`/sales/invoice/${invoice.id}`);
      if (onInvoiceUpdated) onInvoiceUpdated(res.data);
    } catch (err) {
      setError(err.response?.data?.message || 'Unable to refresh invoice status.');
    }
  };

  const handleRecordPayment = async (e) => {
    e.preventDefault();
    if (!payAmount || Number(payAmount) <= 0) return;
    setPaying(true);
    setError('');

    try {
      const res = await api.put(`/sales/invoice/${invoice.id}/pay`, {
        amount: Number(payAmount),
        method: payMethod,
        notes: payNotes
      });
      setPayAmount('');
      setPayNotes('');
      setShowPayForm(false);
      if (onInvoiceUpdated) {
        onInvoiceUpdated(res.data);
      }
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to record payment.');
    } finally {
      setPaying(false);
    }
  };

  const handleOpenDisbForm = () => {
    const expectedFinanced = Math.max(
      0,
      Number(invoice.emi?.financedAmount ?? (Number(invoice.grandTotal || 0) - Number(invoice.emi?.downPayment || 0)))
    );
    setDisbAmount(String(expectedFinanced || ''));
    setDisbDate(new Date().toISOString().slice(0, 10));
    setDisbRef('');
    setDisbNotes('');
    setDisbSettled(true);
    setShowDisbForm(true);
    setShowPayForm(false);
    setError('');
  };

  const handleRecordDisbursement = async (e) => {
    e.preventDefault();
    const amt = Number(disbAmount);
    if (!amt || amt <= 0) {
      setError('Enter a valid positive disbursement amount.');
      return;
    }
    setDisbSaving(true);
    setError('');
    try {
      const res = await api.put(`/sales/invoice/${invoice.id}/disbursement`, {
        amount: amt,
        date: disbDate,
        reference: disbRef.trim(),
        notes: disbNotes.trim(),
        markSettled: disbSettled
      });
      setShowDisbForm(false);
      if (onInvoiceUpdated) {
        onInvoiceUpdated(res.data);
      }
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to record finance disbursement.');
    } finally {
      setDisbSaving(false);
    }
  };

  const getStatusBadge = (status, balance) => {
    const s = status || (balance <= 0 ? 'PAID' : 'UNPAID');
    if (s === 'RETURNED') {
      return <span className="badge badge-info"><RotateCcw size={12} /> RETURNED</span>;
    }
    if (s === 'PARTIAL_RETURN') {
      return <span className="badge badge-warning"><RotateCcw size={12} /> PARTIAL RETURN</span>;
    }
    if (s === 'PAID') {
      return <span className="badge badge-success"><CheckCircle size={12} /> PAID</span>;
    }
    if (s === 'PARTIAL') {
      return <span className="badge badge-warning"><Clock size={12} /> PARTIAL ({currency}{balance.toLocaleString('en-IN')} Due)</span>;
    }
    return <span className="badge badge-danger"><AlertCircle size={12} /> UNPAID ({currency}{balance.toLocaleString('en-IN')})</span>;
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-content invoice-detail-modal" onClick={(e) => e.stopPropagation()}>
        {/* Header */}
        <div className="modal-header">
          <div>
            <div className="flex-align-gap">
              <h3>Invoice #{invoice.invoiceNumber}</h3>
              {getStatusBadge(invoice.status, invoice.balance)}
            </div>
            <p className="modal-subtitle">
              Date: {new Date(invoice.date).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}
            </p>
          </div>
          <button className="modal-close-btn" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <div className="modal-body">
          {/* Top Actions Bar */}
          <div className="invoice-actions-strip">
            <button
              className="btn btn-primary"
              onClick={() => downloadInvoicePDF(invoice, business)}
              title="Download official PDF receipt"
            >
              <Download size={15} /> Download PDF
            </button>

            <button
              className="btn btn-secondary"
              onClick={() => printInvoicePDF(invoice, business)}
              title="Open print preview"
            >
              <Printer size={15} /> Print Invoice
            </button>

            <button
              className="btn btn-outline"
              onClick={() => printThermalReceipt(invoice, business)}
              title="Print 58mm/80mm thermal receipt"
            >
              Thermal Receipt
            </button>

            <button
              className="btn btn-sms"
              onClick={() => {
                onClose();
                if (onOpenSMS) {
                  onOpenSMS({
                    id: invoice.customerId,
                    name: invoice.customerName,
                    phone: invoice.customerPhone,
                    totalBalance: invoice.balance
                  }, invoice);
                }
              }}
              title="Send bill summary to customer phone"
            >
              <MessageSquare size={15} /> 1-Click SMS Bill
            </button>

            {invoice.balance > 0 && !showPayForm && (
              <button
                className="btn btn-outline"
                onClick={() => setShowPayForm(true)}
              >
                <IndianRupee size={15} /> Record Payment
              </button>
            )}

            {canProcessReturn && invoice.emi?.isEmi && !invoice.emi.disbursed && !showDisbForm && (
              <button
                className="btn btn-secondary"
                onClick={handleOpenDisbForm}
              >
                <CheckCircle size={15} /> Add Disbursement ({invoice.emi.financeCompany})
              </button>
            )}

            {invoice.balance > 0 && (
              <button
                className="btn btn-secondary"
                onClick={handleGeneratePaymentLink}
                disabled={generatingLink}
                title="Create a shareable online payment link"
              >
                <Link2 size={15} /> {generatingLink ? 'Creating Link...' : 'Payment Link'}
              </button>
            )}

            {canProcessReturn && hasReturnableItems && !showReturnForm && (
              <button
                className="btn btn-outline"
                onClick={handleOpenReturnForm}
                title="Return items and issue a Credit Note"
              >
                <RotateCcw size={15} /> Return Items
              </button>
            )}
          </div>

          {/* Inline Sales Return / Credit Note Form */}
          {showReturnForm && (
            <form className="quick-pay-card" style={{ background: '#fff7ed', borderColor: '#fed7aa' }} onSubmit={handleProcessReturn}>
              <h4 style={{ margin: '0 0 8px 0', color: '#9a3412' }}>
                <RotateCcw size={14} style={{ verticalAlign: 'middle', marginRight: 6 }} />
                Issue Credit Note / Sales Return
              </h4>
              {error && <div className="alert alert-error">{error}</div>}
              <div className="table-responsive mb-2">
                <table className="data-table compact-table">
                  <thead>
                    <tr>
                      <th>Product</th>
                      <th className="text-center">Returnable</th>
                      <th className="text-center">Return Qty</th>
                    </tr>
                  </thead>
                  <tbody>
                    {returnableItems.filter((it) => it.remaining > 0).map((it) => (
                      <tr key={it.key}>
                        <td><strong>{it.productName}</strong></td>
                        <td className="text-center">{it.remaining}</td>
                        <td className="text-center">
                          <input
                            type="number"
                            min="0"
                            max={it.remaining}
                            value={returnQuantities[it.key] ?? 0}
                            onChange={(e) =>
                              setReturnQuantities({
                                ...returnQuantities,
                                [it.key]: Math.max(0, Math.min(it.remaining, Number(e.target.value) || 0))
                              })
                            }
                            style={{ width: 70, textAlign: 'center', padding: '4px 6px' }}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="form-row">
                <input
                  type="text"
                  placeholder="Return reason (e.g. Defective, Size issue)"
                  value={returnReason}
                  onChange={(e) => setReturnReason(e.target.value)}
                  required
                />
                <select value={refundMethod} onChange={(e) => setRefundMethod(e.target.value)}>
                  <option value="Cash">Refund via Cash</option>
                  <option value="UPI">Refund via UPI</option>
                  <option value="Card">Refund via Card</option>
                  <option value="Credit Note">Store Credit / Balance Adj.</option>
                </select>
              </div>
              <div className="form-actions mt-2">
                <button type="submit" className="btn btn-primary" disabled={returning}>
                  {returning ? 'Processing...' : 'Confirm Return & Restore Stock'}
                </button>
                <button type="button" className="btn btn-outline" onClick={() => setShowReturnForm(false)}>
                  Cancel
                </button>
              </div>
            </form>
          )}

          {/* Shareable Online Payment Link Card */}
          {paymentLink && invoice.balance > 0 && (
            <div className="quick-pay-card" style={{ background: '#eff6ff', borderColor: '#bfdbfe' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, flexWrap: 'wrap', gap: 8 }}>
                <h4 style={{ margin: 0, color: '#1e40af' }}>
                  <Link2 size={14} style={{ verticalAlign: 'middle', marginRight: 6 }} />
                  Online Payment Link ({paymentLink.provider === 'razorpay' ? 'Razorpay' : 'Hosted Checkout'})
                </h4>
                <button
                  type="button"
                  className="btn btn-small btn-outline"
                  onClick={handleRefreshInvoiceStatus}
                  title="Check if customer completed payment"
                >
                  <RefreshCw size={12} /> Refresh Status
                </button>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <input
                  type="text"
                  readOnly
                  value={paymentLink.paymentUrl}
                  style={{ flex: '1 1 180px', minWidth: 0, background: '#fff' }}
                />
                <button type="button" className="btn btn-small btn-primary" onClick={handleCopyPaymentLink}>
                  {linkCopied ? <><Check size={13} /> Copied</> : <><Copy size={13} /> Copy</>}
                </button>
                <a
                  href={paymentLink.paymentUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="btn btn-small btn-secondary"
                >
                  <ExternalLink size={13} /> Open
                </a>
                {onOpenSMS && (
                  <button
                    type="button"
                    className="btn btn-small btn-sms"
                    onClick={() => {
                      onClose();
                      onOpenSMS(
                        {
                          id: invoice.customerId,
                          name: invoice.customerName,
                          phone: invoice.customerPhone,
                          totalBalance: invoice.balance
                        },
                        { ...invoice, paymentUrl: paymentLink.paymentUrl }
                      );
                    }}
                  >
                    <MessageSquare size={13} /> Send Link
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Inline EMI Finance Disbursement Form */}
          {showDisbForm && invoice.emi?.isEmi && (
            <form className="quick-pay-card" onSubmit={handleRecordDisbursement}>
              <h4>Record {invoice.emi.financeCompany} Finance Disbursement</h4>
              <p className="small-text muted mb-2">
                Grand Total: {formatCurrency(invoice.grandTotal, currency)} &bull; Down Payment: {formatCurrency(invoice.emi.downPayment || 0, currency)} &bull; Expected from Finance: {formatCurrency(invoice.emi.financedAmount ?? Math.max(0, (invoice.grandTotal || 0) - (invoice.emi.downPayment || 0)), currency)}
              </p>
              {error && <div className="alert alert-error">{error}</div>}
              <div className="form-row">
                <input
                  type="number"
                  step="any"
                  min="1"
                  placeholder={`Disbursed Amount (${currency})`}
                  value={disbAmount}
                  onChange={(e) => setDisbAmount(e.target.value)}
                  required
                />
                <input
                  type="date"
                  value={disbDate}
                  onChange={(e) => setDisbDate(e.target.value)}
                />
                <input
                  type="text"
                  placeholder="UTR / Finance Ref # (optional)"
                  value={disbRef}
                  onChange={(e) => setDisbRef(e.target.value)}
                />
              </div>
              <div className="form-group mt-2">
                <input
                  type="text"
                  placeholder="Notes (optional, e.g. subvention deducted)"
                  value={disbNotes}
                  onChange={(e) => setDisbNotes(e.target.value)}
                />
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.84rem', marginTop: '6px', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={disbSettled}
                  onChange={(e) => setDisbSettled(e.target.checked)}
                />
                Mark EMI bill fully settled (if finance deducted processing/dealer fee)
              </label>
              <div className="form-actions mt-2">
                <button type="submit" className="btn btn-primary" disabled={disbSaving}>
                  {disbSaving ? 'Saving...' : 'Save Disbursement'}
                </button>
                <button type="button" className="btn btn-outline" onClick={() => setShowDisbForm(false)}>
                  Cancel
                </button>
              </div>
            </form>
          )}

          {/* Inline Payment Form */}
          {showPayForm && (
            <form className="quick-pay-card" onSubmit={handleRecordPayment}>
              <h4>Record Payment for Balance ({currency}{invoice.balance.toLocaleString('en-IN')})</h4>
              {error && <div className="alert alert-error">{error}</div>}
              <div className="form-row">
                <input
                  type="number"
                  step="any"
                  max={invoice.balance}
                  placeholder={`Amount (${currency})`}
                  value={payAmount}
                  onChange={(e) => setPayAmount(e.target.value)}
                  required
                />
                <select value={payMethod} onChange={(e) => setPayMethod(e.target.value)}>
                  <option value="Cash">Cash</option>
                  <option value="UPI">UPI / QR Code</option>
                  <option value="Card">Debit / Credit Card</option>
                  <option value="Bank Transfer">Bank Transfer (NEFT/IMPS)</option>
                  <option value="Cheque">Cheque</option>
                </select>
                <input
                  type="text"
                  placeholder="Notes / Reference #"
                  value={payNotes}
                  onChange={(e) => setPayNotes(e.target.value)}
                />
              </div>
              <div className="form-actions mt-2">
                <button type="submit" className="btn btn-primary" disabled={paying}>
                  {paying ? 'Saving...' : 'Confirm Payment'}
                </button>
                <button type="button" className="btn btn-outline" onClick={() => setShowPayForm(false)}>
                  Cancel
                </button>
              </div>
            </form>
          )}

          {/* Customer & Bill Meta Details Grid */}
          <div className="invoice-meta-grid">
            <div className="meta-card">
              <div className="meta-card-title"><User size={14} /> Customer Information</div>
              <div className="meta-card-content">
                <strong>{invoice.customerName || 'Walk-in Customer'}</strong>
                {invoice.customerPhone && <div>Phone: {invoice.customerPhone}</div>}
                {invoice.customerAddress && <div>Address: {invoice.customerAddress}</div>}
                {invoice.customerGstin && <div>GSTIN: {invoice.customerGstin}</div>}
              </div>
            </div>

            <div className="meta-card">
              <div className="meta-card-title"><CreditCard size={14} /> Payment & Billing Details</div>
              <div className="meta-card-content">
                <div><strong>Initial Payment Mode:</strong> {invoice.paymentMethod || 'Cash'}</div>
                <div><strong>Invoice Date:</strong> {new Date(invoice.date).toLocaleString('en-IN')}</div>
                {invoice.createdBy?.name && (
                  <div><strong>Billed By:</strong> {invoice.createdBy.name} ({invoice.createdBy.role})</div>
                )}
                {invoice.emi?.isEmi && (
                  <div style={{ marginTop: '6px', padding: '6px 8px', background: '#eff6ff', borderRadius: '6px', border: '1px solid #bfdbfe' }}>
                    <div><strong>EMI Finance:</strong> {invoice.emi.financeCompany}</div>
                    <div>
                      <strong>Down Payment:</strong> {formatCurrency(invoice.emi.downPayment || 0, currency)}
                      {invoice.balance > 0 ? ` (Due: ${formatCurrency(invoice.balance, currency)})` : ' (Paid)'}
                    </div>
                    <div>
                      <strong>Financed Amount:</strong> {formatCurrency(invoice.emi.financedAmount ?? Math.max(0, (invoice.grandTotal || 0) - (invoice.emi.downPayment || 0)), currency)}
                    </div>
                    {(invoice.emi.emiAmount > 0 || invoice.emi.tenureMonths > 0) && (
                      <div>
                        <strong>EMI Plan:</strong> {formatCurrency(invoice.emi.emiAmount || 0, currency)} &times; {invoice.emi.tenureMonths || 0} months
                      </div>
                    )}
                    <div>
                      <strong>Disbursement:</strong>{' '}
                      {invoice.emi.disbursed
                        ? `Disbursed ${formatCurrency(invoice.emi.disbursementAmount || 0, currency)} on ${new Date(invoice.emi.disbursementDate).toLocaleDateString('en-IN')}${invoice.emi.disbursementRef ? ` (Ref: ${invoice.emi.disbursementRef})` : ''}${invoice.emi.dealerDeduction > 0 ? ` • Fee/Ded: ${formatCurrency(invoice.emi.dealerDeduction, currency)}` : ''}`
                        : 'Pending (from Finance)'}
                    </div>
                  </div>
                )}
                {invoice.dueDate && (
                  <div><strong>Due Date:</strong> {new Date(invoice.dueDate).toLocaleDateString('en-IN')}</div>
                )}
                {invoice.notes && <div><strong>Notes:</strong> {invoice.notes}</div>}
              </div>
            </div>
          </div>

          {/* Items Table */}
          <div className="table-responsive mt-3">
            <table className="data-table invoice-items-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Product / Item</th>
                  <th>SKU</th>
                  <th className="text-center">Qty</th>
                  <th className="text-right">Unit Price</th>
                  {invoice.items?.some(i => i.discount > 0) && <th className="text-center">Disc</th>}
                  <th className="text-right">Total</th>
                </tr>
              </thead>
              <tbody>
                {(invoice.items || []).map((item, index) => (
                  <tr key={index}>
                    <td>{index + 1}</td>
                    <td>
                      <strong>{item.productName}</strong>
                      {(item.variant || item.color) && (
                        <div className="small-text muted">{[item.variant, item.color].filter(Boolean).join(' • ')}</div>
                      )}
                      {item.imei && (
                        <div className="small-text" style={{ fontFamily: 'monospace' }}>
                          IMEI/SN: {item.imei}
                        </div>
                      )}
                    </td>
                    <td><span className="sku-tag">{item.sku || '-'}</span></td>
                    <td className="text-center">{item.quantity}</td>
                    <td className="text-right">{formatCurrency(item.unitPrice, currency)}</td>
                    {invoice.items?.some(i => i.discount > 0) && (
                      <td className="text-center">{item.discount ? `${item.discount}%` : '-'}</td>
                    )}
                    <td className="text-right font-bold">
                      {formatCurrency(item.total || (item.quantity * item.unitPrice), currency)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Financial Summary */}
          <div className="invoice-summary-container">
            <div className="invoice-summary-box">
              <div className="summary-row">
                <span>Subtotal:</span>
                <span>{formatCurrency(invoice.subtotal || invoice.grandTotal, currency)}</span>
              </div>
              {invoice.discountTotal > 0 && (
                <div className="summary-row text-success">
                  <span>Discount:</span>
                  <span>-{formatCurrency(invoice.discountTotal, currency)}</span>
                </div>
              )}
              {invoice.taxTotal > 0 && (
                <div className="summary-row">
                  <span>Tax / GST ({invoice.taxRate || 0}%):</span>
                  <span>+{formatCurrency(invoice.taxTotal, currency)}</span>
                </div>
              )}
              <div className="summary-row summary-grand-total">
                <span>Grand Total:</span>
                <span>{formatCurrency(invoice.grandTotal, currency)}</span>
              </div>
              {Number(invoice.returnedTotal || 0) > 0 && (
                <div className="summary-row text-danger">
                  <span>Returned / Credit Notes:</span>
                  <span>-{formatCurrency(invoice.returnedTotal, currency)}</span>
                </div>
              )}
              <div className="summary-row">
                <span>Total Paid (Net):</span>
                <span className="text-success font-bold">{formatCurrency(invoice.amountPaid, currency)}</span>
              </div>
              <div className="summary-row summary-balance-row">
                <span>Balance Due:</span>
                <span className={invoice.balance > 0 ? 'text-danger font-bold' : 'text-success font-bold'}>
                  {invoice.balance > 0 ? formatCurrency(invoice.balance, currency) : `${currency}0.00 (PAID)`}
                </span>
              </div>
            </div>
          </div>

          {/* Payment History Audit */}
          {invoice.paymentHistory && invoice.paymentHistory.length > 0 && (
            <div className="payment-history-section mt-4">
              <h4>Payment History ({invoice.paymentHistory.length})</h4>
              <div className="payment-history-list">
                {invoice.paymentHistory.map((p, idx) => (
                  <div className="payment-history-item" key={p.id || idx}>
                    <div className="payment-history-left">
                      <span className={`badge ${Number(p.amount) < 0 ? 'badge-warning' : 'badge-success'}`}>
                        {Number(p.amount) < 0 ? <RotateCcw size={11} /> : <CheckCircle size={11} />} {p.method || 'Payment'}
                      </span>
                      <span className="payment-history-date">
                        {new Date(p.date).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}
                      </span>
                      {p.notes && <span className="payment-history-notes">• {p.notes}</span>}
                    </div>
                    <div className={`payment-history-amount ${Number(p.amount) < 0 ? 'text-danger' : ''}`}>
                      {Number(p.amount) < 0 ? `-${formatCurrency(Math.abs(p.amount), currency)}` : formatCurrency(p.amount, currency)}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Credit Notes / Sales Returns Audit */}
          {invoice.returns && invoice.returns.length > 0 && (
            <div className="payment-history-section mt-4">
              <h4>Credit Notes &amp; Returns ({invoice.returns.length})</h4>
              <div className="payment-history-list">
                {invoice.returns.map((ret) => (
                  <div className="payment-history-item" key={ret.id} style={{ background: '#fff7ed', borderColor: '#fed7aa' }}>
                    <div className="payment-history-left">
                      <span className="badge badge-warning"><RotateCcw size={11} /> {ret.creditNoteNumber}</span>
                      <span className="payment-history-date">
                        {new Date(ret.date).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}
                      </span>
                      <span className="payment-history-notes">
                        • {(ret.items || []).map((i) => `${i.productName} x${i.quantity}`).join(', ')} ({ret.reason})
                      </span>
                    </div>
                    <div className="payment-history-amount text-danger">
                      -{formatCurrency(ret.amount, currency)}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="modal-footer">
          <button type="button" className="btn btn-outline" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
