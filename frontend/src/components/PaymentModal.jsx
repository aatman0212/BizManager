import { useState, useEffect } from 'react';
import {
  X,
  QrCode,
  Banknote,
  CreditCard,
  Clock,
  CheckCircle,
  AlertCircle,
  Copy,
  Check,
  Building,
  Lock
} from 'lucide-react';
import QRCode from 'qrcode';
import api from '../api';
import { getUpiPaymentUrl, formatCurrency } from '../utils/pdfGenerator';
import { openRazorpayCheckout } from '../utils/razorpay';

export default function PaymentModal({
  isOpen,
  onClose,
  cart = [],
  customer = {},
  summary = {}, // { subtotal, discountTotal, taxTotal, taxRate, taxMode, grandTotal }
  business = {},
  paymentMethod = 'UPI', // Passed from POS screen selection
  initialAmountPaid,
  emiInfo = null,
  onConfirmCheckout,
  submitting = false
}) {
  if (!isOpen) return null;

  const currency = business.currency || '₹';
  const grandTotal = summary.grandTotal || 0;
  const collectTarget = emiInfo?.isEmi
    ? Math.max(0, Math.min(grandTotal, Number(emiInfo.downPayment || 0)))
    : grandTotal;
  const financedAmount = emiInfo?.isEmi
    ? Math.max(0, Number(emiInfo.financedAmount ?? (grandTotal - collectTarget)))
    : 0;

  // Active payment method strictly follows POS selection
  const activeMethod = paymentMethod === 'Credit/Due' ? 'Credit' : (paymentMethod || 'UPI');
  const resolvedInitialPaid =
    activeMethod === 'Credit'
      ? 0
      : Math.max(0, Math.min(collectTarget, initialAmountPaid !== undefined ? Number(initialAmountPaid) : collectTarget));

  // Amount Inputs
  const [amountPaid, setAmountPaid] = useState(resolvedInitialPaid);
  const [cashTendered, setCashTendered] = useState(resolvedInitialPaid);
  const [cardRef, setCardRef] = useState('');
  const [notes, setNotes] = useState('');

  // UPI QR Code & Razorpay Gateway
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [upiCopied, setUpiCopied] = useState(false);
  const [razorpayEnabled, setRazorpayEnabled] = useState(false);
  const [razorpayProcessing, setRazorpayProcessing] = useState(false);
  const [gatewayError, setGatewayError] = useState('');

  // Sync default amount when modal opens or total/initialAmountPaid changes
  useEffect(() => {
    setAmountPaid(resolvedInitialPaid);
    setCashTendered(resolvedInitialPaid);
    setGatewayError('');
    api
      .get('/payments/config')
      .then((res) => setRazorpayEnabled(Boolean(res.data?.razorpayEnabled)))
      .catch(() => setRazorpayEnabled(false));
  }, [grandTotal, isOpen, paymentMethod, initialAmountPaid]);

  const calculatedPaid =
    activeMethod === 'Credit'
      ? 0
      : Math.max(0, Math.min(collectTarget, Number(amountPaid) || 0));
  const pendingBalance = Math.max(0, collectTarget - calculatedPaid);
  const changeToReturn = activeMethod === 'Cash' ? Math.max(0, (Number(cashTendered) || 0) - collectTarget) : 0;

  // Generate UPI QR Code dynamically for the exact amount being paid now (supports partial & full)
  useEffect(() => {
    if (activeMethod === 'UPI') {
      const qrAmount = calculatedPaid > 0 ? calculatedPaid : collectTarget;
      const fakeInvForQr = {
        invoiceNumber: 'BILL',
        grandTotal: qrAmount,
        balance: qrAmount
      };

      const upiLink = getUpiPaymentUrl(fakeInvForQr, business);
      if (upiLink && business.upiId) {
        QRCode.toDataURL(upiLink, { width: 240, margin: 1, errorCorrectionLevel: 'M' })
          .then((url) => setQrDataUrl(url))
          .catch(() => setQrDataUrl(''));
      } else {
        setQrDataUrl('');
      }
    }
  }, [collectTarget, calculatedPaid, activeMethod, business]);

  const updateCashTendered = (nextVal) => {
    setCashTendered(nextVal);
    setAmountPaid(Math.min(collectTarget, Math.max(0, Number(nextVal) || 0)));
  };

  const handleCopyUpi = () => {
    if (business.upiId) {
      navigator.clipboard.writeText(business.upiId);
      setUpiCopied(true);
      setTimeout(() => setUpiCopied(false), 2000);
    }
  };

  const handleFinalSubmit = () => {
    const payload = {
      paymentMethod: activeMethod === 'Credit' ? 'Credit/Due' : activeMethod,
      amountPaid: calculatedPaid,
      cashAmount: activeMethod === 'Cash' ? calculatedPaid : 0,
      upiAmount: activeMethod === 'UPI' ? calculatedPaid : 0,
      cardAmount: activeMethod === 'Card' ? calculatedPaid : 0,
      notes: [cardRef.trim() ? `Ref: ${cardRef.trim()}` : '', notes.trim()].filter(Boolean).join(' • ')
    };
    onConfirmCheckout(payload);
  };

  const handlePayWithRazorpay = async () => {
    if (calculatedPaid < 1) {
      setGatewayError('Minimum online Razorpay payment amount is 1.00.');
      return;
    }
    setRazorpayProcessing(true);
    setGatewayError('');
    try {
      const orderRes = await api.post('/payments/razorpay/order', {
        amount: calculatedPaid,
        customerId: customer?.id || 'WALK_IN'
      });
      const order = orderRes.data;

      const rzpResponse = await openRazorpayCheckout({
        keyId: order.keyId,
        orderId: order.orderId,
        amountPaise: order.amount,
        currency: order.currency,
        businessName: business?.businessName || 'BizManager',
        description: `POS Sale - ${customer?.name || 'Walk-in Customer'}`,
        prefill: {
          name: customer?.name,
          contact: customer?.phone
        }
      });

      const verifyRes = await api.post('/payments/razorpay/verify', {
        ...rzpResponse,
        customerId: customer?.id || undefined,
        amount: order.amountRupees,
        method: activeMethod
      });

      onConfirmCheckout({
        paymentMethod: activeMethod,
        amountPaid: calculatedPaid,
        cashAmount: 0,
        upiAmount: activeMethod === 'UPI' ? calculatedPaid : 0,
        cardAmount: activeMethod === 'Card' ? calculatedPaid : 0,
        notes: [
          `Razorpay Verified (${verifyRes.data?.paymentId || rzpResponse.razorpay_payment_id})`,
          cardRef.trim() ? `Ref: ${cardRef.trim()}` : '',
          notes.trim()
        ]
          .filter(Boolean)
          .join(' • ')
      });
    } catch (err) {
      if (!err?.cancelled) {
        setGatewayError(err.response?.data?.message || err.message || 'Razorpay payment failed.');
      }
    } finally {
      setRazorpayProcessing(false);
    }
  };

  return (
    <div className="modal-backdrop">
      <div className="modal-content payment-gateway-modal animate-scale-in" style={{ maxWidth: '580px', borderRadius: '16px' }}>
        {/* Header */}
        <div className="modal-header payment-gateway-header" style={{ padding: '16px 20px' }}>
          <div>
            <div className="flex-align-gap">
              <span className="payment-badge-pill">
                {activeMethod === 'UPI' ? 'UPI PAYMENT' : activeMethod === 'Cash' ? 'CASH PAYMENT' : activeMethod === 'Card' ? 'CARD PAYMENT' : 'CREDIT / DUE'}
              </span>
              <h3 className="modal-title m-0">Collect Payment</h3>
            </div>
            <p className="modal-subtitle">
              Customer: <strong>{customer.name || 'Walk-in Customer'}</strong> {customer.phone ? `(${customer.phone})` : ''} • {cart.length} item(s)
            </p>
          </div>
          <button className="modal-close-btn" onClick={onClose} disabled={submitting}>
            <X size={18} />
          </button>
        </div>

        <div className="modal-body payment-gateway-body" style={{ padding: '18px 22px' }}>
          {/* Top Amount Banner */}
          <div className="payment-amount-banner" style={{ margin: '0 0 16px 0' }}>
            <div className="banner-subtext">{emiInfo?.isEmi ? 'TOTAL BILL AMOUNT (EMI SALE)' : 'TOTAL BILL AMOUNT'}</div>
            <div className="banner-amount-value">{formatCurrency(grandTotal, currency)}</div>
            <div className="banner-details">
              <span>Subtotal: {formatCurrency(summary.subtotal, currency)}</span>
              {summary.discountTotal > 0 && <span> • Disc: -{formatCurrency(summary.discountTotal, currency)}</span>}
              {summary.taxTotal > 0 && <span> • GST ({summary.taxRate}% {summary.taxMode === 'inclusive' ? 'Incl.' : ''}): {formatCurrency(summary.taxTotal, currency)}</span>}
            </div>
          </div>

          {emiInfo?.isEmi && (
            <div className="alert alert-info mb-3" style={{ fontSize: '0.84rem', flexDirection: 'column', alignItems: 'flex-start', gap: '4px' }}>
              <div>
                <strong>Finance EMI ({emiInfo.financeCompany})</strong>
                {emiInfo.emiAmount > 0 && emiInfo.tenureMonths > 0
                  ? ` • ${formatCurrency(emiInfo.emiAmount, currency)} × ${emiInfo.tenureMonths} months`
                  : ''}
              </div>
              <div>
                Down Payment: <strong>{formatCurrency(collectTarget, currency)}</strong> &bull; Financed by {emiInfo.financeCompany}: <strong>{formatCurrency(financedAmount, currency)}</strong>
                {pendingBalance > 0 ? ` • Down Payment Due: ${formatCurrency(pendingBalance, currency)}` : ' • Customer Due: ₹0'}
              </div>
            </div>
          )}

          {gatewayError && (
            <div className="alert alert-error mb-3">
              <AlertCircle size={16} />
              <span>{gatewayError}</span>
            </div>
          )}

          {/* 1. UPI QR Code Gateway View */}
          {activeMethod === 'UPI' && (
            <div className="payment-tab-content-card" style={{ background: '#ffffff', border: '1.5px solid #cbd5e1' }}>
              <div className="upi-gateway-view">
                <div className="upi-qr-column" style={{ textAlign: 'center' }}>
                  {qrDataUrl ? (
                    <div className="upi-qr-frame">
                      <img src={qrDataUrl} alt="UPI Payment QR Code" className="upi-live-qr" style={{ width: '180px', height: '180px' }} />
                      <div className="upi-scan-hint">Scan with GPay / PhonePe / Paytm / BHIM</div>
                    </div>
                  ) : (
                    <div className="upi-no-qr-card">
                      <AlertCircle size={32} className="text-warning" style={{ margin: '0 auto 8px auto' }} />
                      <strong>UPI ID Not Set</strong>
                      <p style={{ fontSize: '0.8rem', color: '#64748b' }}>Configure your UPI ID in Settings to display live QR code.</p>
                    </div>
                  )}
                </div>

                <div className="upi-meta-column">
                  <div className="upi-meta-group">
                    <label style={{ fontSize: '0.78rem', color: '#64748b', fontWeight: 600 }}>Receiving UPI VPA</label>
                    <div className="upi-id-badge">
                      <span>{business.upiId || 'Not Set (Check Settings)'}</span>
                      {business.upiId && (
                        <button type="button" className="btn-copy-upi" onClick={handleCopyUpi} title="Copy UPI ID">
                          {upiCopied ? <Check size={14} className="text-success" /> : <Copy size={14} />}
                        </button>
                      )}
                    </div>
                  </div>

                  {/* PARTIAL OR FULL UPI AMOUNT */}
                  <div className="upi-meta-group mt-3">
                    <label style={{ fontSize: '0.78rem', color: '#64748b', fontWeight: 600 }}>
                      Amount Paying Now via UPI ({currency})
                    </label>
                    <input
                      type="number"
                      step="any"
                      min="0"
                      max={collectTarget}
                      className="form-control font-bold"
                      style={{ fontSize: '1.15rem', padding: '8px 12px' }}
                      value={amountPaid}
                      onChange={(e) => setAmountPaid(e.target.value)}
                    />
                    {pendingBalance > 0 && (
                      <div className="text-warning" style={{ fontSize: '0.8rem', fontWeight: 700, marginTop: '4px' }}>
                        Pending Balance (Partial Bill): {formatCurrency(pendingBalance, currency)}
                      </div>
                    )}
                  </div>

                  <div className="upi-status-indicator mt-3">
                    <CheckCircle size={16} className="text-success" />
                    <span style={{ fontSize: '0.78rem' }}>Customer will see <strong>{formatCurrency(calculatedPaid, currency)}</strong> on their UPI app</span>
                  </div>
                </div>
              </div>

              {/* SINGLE CLEAR CONFIRM BUTTON */}
              <div className="mt-4 pt-3 border-top" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                {razorpayEnabled && calculatedPaid >= 1 && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    style={{ width: '100%', padding: '12px', fontSize: '0.98rem', fontWeight: 700 }}
                    disabled={submitting || razorpayProcessing}
                    onClick={handlePayWithRazorpay}
                  >
                    <CreditCard size={18} />
                    <span>
                      {razorpayProcessing
                        ? 'Verifying Razorpay Payment...'
                        : `Pay ${formatCurrency(calculatedPaid, currency)} via Razorpay Checkout`}
                    </span>
                  </button>
                )}

                <button
                  type="button"
                  className="btn btn-primary"
                  style={{
                    width: '100%',
                    padding: '13px',
                    fontSize: '1rem',
                    fontWeight: 700,
                    background: '#059669',
                    borderColor: '#047857',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '8px'
                  }}
                  disabled={submitting || razorpayProcessing}
                  onClick={handleFinalSubmit}
                >
                  <CheckCircle size={20} />
                  <span>
                    {submitting
                      ? 'Processing Payment...'
                      : pendingBalance > 0
                      ? `Save Partial UPI Bill (Paid ${formatCurrency(calculatedPaid, currency)}, Due ${formatCurrency(pendingBalance, currency)})`
                      : `Confirm UPI Payment Received (${formatCurrency(calculatedPaid, currency)})`}
                  </span>
                </button>
              </div>
            </div>
          )}

          {/* 2. Cash Payment View */}
          {activeMethod === 'Cash' && (
            <div className="payment-tab-content-card" style={{ background: '#ffffff', border: '1.5px solid #cbd5e1' }}>
              <div className="form-grid">
                <div className="form-group">
                  <label className="form-label">{emiInfo?.isEmi ? `Down Payment Due (${currency})` : `Total Bill Amount (${currency})`}</label>
                  <div style={{
                    background: '#f1f5f9',
                    border: '1.5px solid #cbd5e1',
                    borderRadius: '8px',
                    padding: '10px 14px',
                    fontSize: '1.2rem',
                    fontWeight: 800,
                    color: '#1e293b'
                  }}>
                    {formatCurrency(collectTarget, currency)}
                  </div>
                </div>

                <div className="form-group">
                  <label className="form-label">Cash Tendered by Customer ({currency})</label>
                  <input
                    type="number"
                    className="form-control font-bold"
                    style={{ fontSize: '1.2rem', padding: '10px 12px' }}
                    value={cashTendered}
                    onChange={(e) => updateCashTendered(e.target.value)}
                    autoFocus
                  />
                </div>
              </div>

              {/* Quick Cash Denomination Buttons */}
              <div className="quick-denominations-row mt-2">
                <span className="deno-label">Quick Tender:</span>
                <button type="button" className="btn-deno" onClick={() => updateCashTendered(collectTarget)}>
                  Exact ({currency}{collectTarget})
                </button>
                <button type="button" className="btn-deno" onClick={() => updateCashTendered(Number(cashTendered || 0) + 100)}>
                  +100
                </button>
                <button type="button" className="btn-deno" onClick={() => updateCashTendered(Number(cashTendered || 0) + 500)}>
                  +500
                </button>
                <button type="button" className="btn-deno" onClick={() => updateCashTendered(Math.ceil(collectTarget / 500) * 500)}>
                  Round 500
                </button>
                <button type="button" className="btn-deno" onClick={() => updateCashTendered(Math.ceil(collectTarget / 1000) * 1000)}>
                  Round 1000
                </button>
              </div>

              {/* Pending Balance Box (when partial cash payment) */}
              {pendingBalance > 0 && (
                <div className="alert alert-warning mt-3 m-0">
                  <AlertCircle size={16} />
                  <span>
                    <strong>{emiInfo?.isEmi ? 'Down Payment Due:' : 'Partial Payment:'}</strong> {formatCurrency(pendingBalance, currency)} will remain as customer balance due.
                  </span>
                </div>
              )}

              {/* Change Return Box */}
              {Number(cashTendered) > collectTarget && (
                <div className="change-return-box mt-3 animate-fade-in">
                  <div className="change-label">CHANGE TO RETURN CUSTOMER:</div>
                  <div className="change-amount">{formatCurrency(changeToReturn, currency)}</div>
                </div>
              )}

              {/* SINGLE CLEAR CONFIRM BUTTON */}
              <div className="mt-4 pt-3 border-top" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                {razorpayEnabled && calculatedPaid >= 1 && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    style={{ width: '100%', padding: '12px', fontSize: '0.98rem', fontWeight: 700 }}
                    disabled={submitting || razorpayProcessing}
                    onClick={handlePayWithRazorpay}
                  >
                    <CreditCard size={18} />
                    <span>
                      {razorpayProcessing
                        ? 'Verifying Razorpay Payment...'
                        : `Pay ${formatCurrency(calculatedPaid, currency)} via Razorpay Checkout`}
                    </span>
                  </button>
                )}

                <button
                  type="button"
                  className="btn btn-primary"
                  style={{
                    width: '100%',
                    padding: '13px',
                    fontSize: '1rem',
                    fontWeight: 700,
                    background: '#059669',
                    borderColor: '#047857',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '8px'
                  }}
                  disabled={submitting || razorpayProcessing}
                  onClick={handleFinalSubmit}
                >
                  <CheckCircle size={20} />
                  <span>
                    {submitting
                      ? 'Processing Payment...'
                      : pendingBalance > 0
                      ? `Save Partial Cash Bill (Paid ${formatCurrency(calculatedPaid, currency)}, Due ${formatCurrency(pendingBalance, currency)})`
                      : `Confirm Cash Received (${formatCurrency(calculatedPaid, currency)})`}
                  </span>
                </button>
              </div>
            </div>
          )}

          {/* 3. Card / Bank Transfer / Cheque Payment View */}
          {['Card', 'Bank Transfer', 'Cheque'].includes(activeMethod) && (
            <div className="payment-tab-content-card" style={{ background: '#ffffff', border: '1.5px solid #cbd5e1' }}>
              <div className="form-grid">
                <div className="form-group">
                  <label className="form-label">Amount Paid Now ({currency})</label>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    max={collectTarget}
                    className="form-control font-bold"
                    style={{ fontSize: '1.2rem', padding: '10px 12px' }}
                    value={amountPaid}
                    onChange={(e) => setAmountPaid(e.target.value)}
                  />
                  {pendingBalance > 0 && (
                    <div className="text-warning" style={{ fontSize: '0.8rem', fontWeight: 700, marginTop: '4px' }}>
                      Pending Balance (Partial Bill): {formatCurrency(pendingBalance, currency)}
                    </div>
                  )}
                </div>

                <div className="form-group">
                  <label className="form-label">{activeMethod} Reference / Cheque # (Optional)</label>
                  <input
                    type="text"
                    placeholder="e.g. TXN-8942"
                    value={cardRef}
                    onChange={(e) => setCardRef(e.target.value)}
                    className="form-control"
                  />
                </div>
              </div>

              {/* SINGLE CLEAR CONFIRM BUTTON */}
              <div className="mt-4 pt-3 border-top" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                {razorpayEnabled && calculatedPaid >= 1 && ['Card', 'Bank Transfer'].includes(activeMethod) && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    style={{ width: '100%', padding: '12px', fontSize: '0.98rem', fontWeight: 700 }}
                    disabled={submitting || razorpayProcessing}
                    onClick={handlePayWithRazorpay}
                  >
                    <CreditCard size={18} />
                    <span>
                      {razorpayProcessing
                        ? 'Verifying Razorpay Payment...'
                        : `Pay ${formatCurrency(calculatedPaid, currency)} via Razorpay Checkout`}
                    </span>
                  </button>
                )}

                <button
                  type="button"
                  className="btn btn-primary"
                  style={{
                    width: '100%',
                    padding: '13px',
                    fontSize: '1rem',
                    fontWeight: 700,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '8px'
                  }}
                  disabled={submitting || razorpayProcessing}
                  onClick={handleFinalSubmit}
                >
                  <CheckCircle size={20} />
                  <span>
                    {submitting
                      ? 'Processing Payment...'
                      : pendingBalance > 0
                      ? `Save Partial ${activeMethod} Bill (Paid ${formatCurrency(calculatedPaid, currency)}, Due ${formatCurrency(pendingBalance, currency)})`
                      : `Confirm ${activeMethod} Payment (${formatCurrency(calculatedPaid, currency)})`}
                  </span>
                </button>
              </div>
            </div>
          )}

          {/* 4. Credit / Due View */}
          {activeMethod === 'Credit' && (
            <div className="payment-tab-content-card" style={{ background: '#ffffff', border: '1.5px solid #cbd5e1' }}>
              <div className="alert alert-warning m-0 mb-3">
                <AlertCircle size={20} />
                <div>
                  <strong>{emiInfo?.isEmi ? 'EMI Down Payment Due Sale' : 'Credit / Due Sale'}</strong>
                  <p className="m-0 text-xs">
                    The {emiInfo?.isEmi ? 'down payment' : 'full'} amount (<strong>{formatCurrency(collectTarget, currency)}</strong>) will be recorded as pending balance on customer <strong>{customer.name}</strong>'s ledger.
                  </p>
                </div>
              </div>

              {/* SINGLE CLEAR CONFIRM BUTTON */}
              <div className="mt-4 pt-3 border-top">
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{
                    width: '100%',
                    padding: '14px',
                    fontSize: '1.05rem',
                    fontWeight: 800,
                    background: 'linear-gradient(180deg, #f59e0b 0%, #d97706 100%)',
                    borderColor: '#b45309',
                    boxShadow: '0 4px 0 #b45309, 0 8px 16px rgba(217, 119, 6, 0.35)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '8px'
                  }}
                  disabled={submitting}
                  onClick={handleFinalSubmit}
                >
                  <CheckCircle size={20} />
                  <span>{submitting ? 'Processing Sale...' : `Save Credit Sale (${formatCurrency(collectTarget, currency)})`}</span>
                </button>
              </div>
            </div>
          )}

          {/* Remarks */}
          <div className="form-group mt-3">
            <label className="form-label text-xs">Remarks / Notes (Optional)</label>
            <input
              type="text"
              placeholder="e.g. Paid via GPay / 2000 Note"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="form-control form-control-sm"
            />
          </div>
        </div>

        {/* Footer Cancel */}
        <div className="modal-footer" style={{ padding: '12px 20px', background: '#f8fafc' }}>
          <button
            type="button"
            className="btn btn-outline"
            onClick={onClose}
            disabled={submitting}
          >
            Cancel & Return to Cart
          </button>
        </div>
      </div>
    </div>
  );
}
