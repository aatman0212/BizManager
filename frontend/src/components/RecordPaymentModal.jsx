import { useState, useEffect, useRef } from 'react';
import QRCode from 'qrcode';
import {
  X,
  IndianRupee,
  CreditCard,
  QrCode,
  Banknote,
  Building,
  CheckCircle,
  AlertCircle,
  Check,
  Link2,
  Copy,
  ExternalLink,
  MessageSquare,
  RefreshCw,
  ShieldCheck,
  Clock
} from 'lucide-react';
import api from '../api';
import { formatCurrency, getUpiPaymentUrl } from '../utils/pdfGenerator';
import { openRazorpayCheckout } from '../utils/razorpay';

export default function RecordPaymentModal({
  isOpen,
  onClose,
  customer = null,
  invoice = null,
  business = {},
  onSuccess
}) {
  if (!isOpen) return null;

  const currency = business.currency || '₹';
  const targetBalance = invoice
    ? Number(invoice.balance || 0)
    : customer
    ? Number(customer.totalBalance || 0)
    : 0;

  const [amount, setAmount] = useState(targetBalance);
  const [method, setMethod] = useState('UPI'); // Default to UPI / Gateway view so QR & Link are visible immediately
  const [notes, setNotes] = useState('');
  const [utrRef, setUtrRef] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  // QR & Payment Gateway Link State
  const [qrMode, setQrMode] = useState(business?.upiId ? 'upi' : 'link');
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [paymentLink, setPaymentLink] = useState(null);
  const [generatingLink, setGeneratingLink] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);

  // Live Verification State
  const [checkingStatus, setCheckingStatus] = useState(false);
  const [gatewayStatus, setGatewayStatus] = useState(null); // { received, linkStatus, invoiceStatus, balance, latestWebhook, checkedAt }
  const [razorpayEnabled, setRazorpayEnabled] = useState(false);
  const [razorpayCollecting, setRazorpayCollecting] = useState(false);
  const pollTimerRef = useRef(null);

  const clampedAmount = Math.max(0, Math.min(targetBalance, Number(amount) || 0));

  useEffect(() => {
    if (!isOpen) return;
    setAmount(targetBalance);
    setMethod('UPI');
    setQrMode(business?.upiId ? 'upi' : 'link');
    setNotes('');
    setUtrRef('');
    setError('');
    setPaymentLink(null);
    setGatewayStatus(null);
    setLinkCopied(false);
    api
      .get('/payments/config')
      .then((res) => setRazorpayEnabled(Boolean(res.data?.razorpayEnabled)))
      .catch(() => setRazorpayEnabled(false));
  }, [isOpen, targetBalance, business?.upiId]);

  // Auto-generate a payment link whenever the modal opens on UPI/Gateway view
  useEffect(() => {
    if (!isOpen || targetBalance <= 0) return;
    let cancelled = false;

    async function initLink() {
      setGeneratingLink(true);
      try {
        let targetInvoiceId = invoice?.id;
        if (!targetInvoiceId && customer?.id) {
          const invRes = await api.get(`/sales/invoices?customerId=${customer.id}`);
          const unpaid = (invRes.data || []).find((i) => Number(i.balance) > 0);
          targetInvoiceId = unpaid?.id;
        }
        if (!targetInvoiceId || cancelled) return;

        const res = await api.post('/payments/link', {
          invoiceId: targetInvoiceId,
          amount: targetBalance
        });
        if (!cancelled) {
          setPaymentLink(res.data);
        }
      } catch {
        // Non-fatal: manual recording still works
      } finally {
        if (!cancelled) setGeneratingLink(false);
      }
    }

    initLink();
    return () => {
      cancelled = true;
    };
  }, [isOpen, invoice?.id, customer?.id, targetBalance]);

  // Generate QR code (UPI VPA QR or Hosted Gateway Link QR)
  useEffect(() => {
    if (!isOpen || method !== 'UPI') {
      setQrDataUrl('');
      return;
    }

    const payNum = clampedAmount > 0 ? clampedAmount : targetBalance;
    if (payNum <= 0) {
      setQrDataUrl('');
      return;
    }

    let qrContent = '';
    if (qrMode === 'upi' && business?.upiId) {
      qrContent =
        getUpiPaymentUrl(
          { invoiceNumber: invoice?.invoiceNumber || 'DUE', balance: payNum, grandTotal: payNum },
          business
        ) || '';
    } else if (paymentLink?.paymentUrl) {
      qrContent = paymentLink.paymentUrl;
    }

    if (!qrContent) {
      setQrDataUrl('');
      return;
    }

    QRCode.toDataURL(qrContent, { width: 200, margin: 1, errorCorrectionLevel: 'M' })
      .then(setQrDataUrl)
      .catch(() => setQrDataUrl(''));
  }, [isOpen, method, qrMode, clampedAmount, targetBalance, business, invoice, paymentLink?.paymentUrl]);

  // Poll backend every 3s to check whether payment has been received via webhook
  const checkPaymentReceived = async (silent = false) => {
    if (!paymentLink?.linkToken) return;
    if (!silent) setCheckingStatus(true);
    try {
      const res = await api.get(`/payments/link/${paymentLink.linkToken}/status`);
      setGatewayStatus(res.data);
      if (res.data?.received) {
        if (pollTimerRef.current) {
          clearInterval(pollTimerRef.current);
          pollTimerRef.current = null;
        }
        if (onSuccess) onSuccess();
      }
    } catch {
      // Ignore transient poll errors
    } finally {
      if (!silent) setCheckingStatus(false);
    }
  };

  useEffect(() => {
    if (!isOpen || !paymentLink?.linkToken || gatewayStatus?.received) return;

    pollTimerRef.current = setInterval(() => {
      checkPaymentReceived(true);
    }, 3000);

    return () => {
      if (pollTimerRef.current) {
        clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
  }, [isOpen, paymentLink?.linkToken, gatewayStatus?.received]);

  const handleRegenerateForAmount = async () => {
    if (clampedAmount <= 0) {
      setError('Enter an amount greater than 0.');
      return;
    }
    setGeneratingLink(true);
    setError('');
    try {
      let targetInvoiceId = invoice?.id || paymentLink?.invoiceId;
      if (!targetInvoiceId && customer?.id) {
        const invRes = await api.get(`/sales/invoices?customerId=${customer.id}`);
        const unpaid = (invRes.data || []).find((i) => Number(i.balance) > 0);
        targetInvoiceId = unpaid?.id;
      }
      if (!targetInvoiceId) {
        setError('No unpaid invoice found.');
        return;
      }
      const res = await api.post('/payments/link', {
        invoiceId: targetInvoiceId,
        amount: clampedAmount
      });
      setPaymentLink(res.data);
      setGatewayStatus(null);
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to update payment link.');
    } finally {
      setGeneratingLink(false);
    }
  };

  const handleCopyLink = () => {
    if (!paymentLink?.paymentUrl) return;
    navigator.clipboard.writeText(paymentLink.paymentUrl);
    setLinkCopied(true);
    setTimeout(() => setLinkCopied(false), 2000);
  };

  const handleSendLinkWhatsApp = () => {
    if (!paymentLink?.paymentUrl) return;
    const rawPhone = invoice?.customerPhone || customer?.phone || '';
    const digits = rawPhone.replace(/\D/g, '');
    const phone = digits.length === 10 ? `91${digits}` : digits;
    const msg = `Hello ${invoice?.customerName || customer?.name || 'Customer'}, please pay your pending balance of ${formatCurrency(paymentLink.amount, currency)} to ${business.businessName || 'us'} using this secure payment link: ${paymentLink.paymentUrl}`;
    window.open(
      phone ? `https://wa.me/${phone}?text=${encodeURIComponent(msg)}` : `https://wa.me/?text=${encodeURIComponent(msg)}`,
      '_blank'
    );
  };

  const handleCollectWithRazorpay = async () => {
    if (clampedAmount < 1) {
      setError('Minimum Razorpay payment amount is 1.00.');
      return;
    }
    setRazorpayCollecting(true);
    setError('');
    try {
      const targetInvoiceId = invoice?.id || paymentLink?.invoiceId || undefined;
      const orderRes = await api.post('/payments/razorpay/order', {
        amount: clampedAmount,
        invoiceId: targetInvoiceId,
        customerId: customer?.id
      });
      const order = orderRes.data;

      const rzpResponse = await openRazorpayCheckout({
        keyId: order.keyId,
        orderId: order.orderId,
        amountPaise: order.amount,
        currency: order.currency,
        businessName: business?.businessName || 'BizManager',
        description: invoice ? `Due for Invoice #${invoice.invoiceNumber}` : `Due Collection - ${customer?.name || 'Customer'}`,
        prefill: {
          name: invoice?.customerName || customer?.name,
          contact: invoice?.customerPhone || customer?.phone
        },
        notes: {
          invoiceId: targetInvoiceId || '',
          customerId: customer?.id || ''
        }
      });

      const verifyRes = await api.post('/payments/razorpay/verify', {
        ...rzpResponse,
        invoiceId: targetInvoiceId,
        customerId: customer?.id,
        settleCustomerDues: !targetInvoiceId,
        amount: order.amountRupees,
        method: 'Razorpay'
      });

      setGatewayStatus({
        received: true,
        balance: verifyRes.data?.invoice?.balance ?? Math.max(0, targetBalance - order.amountRupees),
        latestWebhook: verifyRes.data?.log || null,
        checkedAt: new Date().toISOString()
      });
      if (onSuccess) onSuccess();
    } catch (err) {
      if (!err?.cancelled) {
        setError(err.response?.data?.message || err.message || 'Razorpay payment verification failed.');
      }
    } finally {
      setRazorpayCollecting(false);
    }
  };

  const handleManualConfirmSubmit = async (e) => {
    e.preventDefault();
    const payNum = Number(amount);
    if (!payNum || payNum <= 0) {
      setError('Please enter a valid payment amount greater than 0.');
      return;
    }

    setLoading(true);
    setError('');
    const combinedNotes = [utrRef.trim() ? `UTR/Ref: ${utrRef.trim()}` : '', notes.trim()].filter(Boolean).join(' • ');

    try {
      if (invoice) {
        await api.put(`/sales/invoice/${invoice.id}/pay`, {
          amount: payNum,
          method,
          notes: combinedNotes
        });
      } else if (customer) {
        await api.post(`/customers/${customer.id}/pay`, {
          amount: payNum,
          method,
          notes: combinedNotes
        });
      }
      if (onSuccess) onSuccess();
      onClose();
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to record payment.');
    } finally {
      setLoading(false);
    }
  };

  const isWebhookReceived = Boolean(gatewayStatus?.received);

  return (
    <div className="modal-backdrop">
      <div className="modal-content animate-scale-in" style={{ maxWidth: '640px', borderRadius: '16px' }}>
        {/* Header */}
        <div className="modal-header" style={{ padding: '16px 20px', borderBottom: '1px solid #e2e8f0' }}>
          <div>
            <div className="flex-align-gap">
              <span className="payment-badge-pill" style={{ background: '#ecfdf5', color: '#059669', borderColor: '#a7f3d0' }}>
                <ShieldCheck size={13} style={{ verticalAlign: 'middle', marginRight: 4 }} /> DUE PAYMENT GATEWAY
              </span>
              <h3 className="modal-title m-0">Collect Pending Balance</h3>
            </div>
            <p className="modal-subtitle">
              {invoice ? (
                <>Bill <strong>#{invoice.invoiceNumber}</strong> • {invoice.customerName || 'Walk-in'}</>
              ) : (
                <>Customer <strong>{customer?.name}</strong> {customer?.phone ? `(${customer.phone})` : ''}</>
              )}
            </p>
          </div>
          <button className="modal-close-btn" onClick={onClose} disabled={loading}>
            <X size={18} />
          </button>
        </div>

        <form onSubmit={handleManualConfirmSubmit}>
          <div className="modal-body" style={{ padding: '18px 20px' }}>
            {error && (
              <div className="alert alert-danger mb-2">
                <AlertCircle size={16} />
                <span>{error}</span>
              </div>
            )}

            {/* Verified Receipt Banner if paid remotely via Webhook */}
            {isWebhookReceived && (
              <div className="alert alert-success" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <CheckCircle size={22} />
                  <div>
                    <strong>PAYMENT RECEIVED &amp; VERIFIED!</strong>
                    <div style={{ fontSize: '0.82rem' }}>
                      {gatewayStatus.latestWebhook?.amount ? `${formatCurrency(gatewayStatus.latestWebhook.amount, currency)} settled` : 'Payment settled'}
                      {gatewayStatus.latestWebhook?.gatewayRef && ` • Ref: ${gatewayStatus.latestWebhook.gatewayRef}`}
                      {` • Remaining Due: ${formatCurrency(gatewayStatus.balance, currency)}`}
                    </div>
                  </div>
                </div>
                <button type="button" className="btn btn-small btn-primary" onClick={onClose}>
                  Done
                </button>
              </div>
            )}

            {/* Amount & Balance Strip */}
            <div style={{
              background: isWebhookReceived ? '#ecfdf5' : '#fef2f2',
              border: `1.5px solid ${isWebhookReceived ? '#a7f3d0' : '#fecaca'}`,
              borderRadius: '12px',
              padding: '12px 16px',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '12px'
            }}>
              <div>
                <div style={{ fontSize: '0.74rem', color: isWebhookReceived ? '#065f46' : '#991b1b', fontWeight: 700, textTransform: 'uppercase' }}>
                  Outstanding Due
                </div>
                <div style={{ fontSize: '1.35rem', fontWeight: 800, color: isWebhookReceived ? '#059669' : '#dc2626' }}>
                  {formatCurrency(isWebhookReceived ? gatewayStatus.balance : targetBalance, currency)}
                </div>
              </div>

              <div style={{ minWidth: '180px' }}>
                <label className="form-label" style={{ fontSize: '0.74rem', marginBottom: 4 }}>Amount to Collect ({currency})</label>
                <input
                  type="number"
                  step="0.01"
                  max={targetBalance}
                  className="form-control font-bold"
                  style={{ fontSize: '1.05rem', padding: '6px 10px', background: '#fff' }}
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  required
                />
              </div>
            </div>

            {/* Quick Amount Chips */}
            <div className="quick-denominations-row">
              <span className="deno-label">Quick Set:</span>
              <button type="button" className="btn-deno" onClick={() => setAmount(targetBalance)}>
                Full ({currency}{targetBalance})
              </button>
              {targetBalance > 500 && (
                <button type="button" className="btn-deno" onClick={() => setAmount(500)}>{currency}500</button>
              )}
              {targetBalance > 1000 && (
                <button type="button" className="btn-deno" onClick={() => setAmount(1000)}>{currency}1,000</button>
              )}
              {targetBalance > 2000 && (
                <button type="button" className="btn-deno" onClick={() => setAmount(2000)}>{currency}2,000</button>
              )}
            </div>

            {/* Payment Mode Tabs */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '8px' }}>
              {[
                { id: 'UPI', label: 'UPI / Gateway', icon: QrCode },
                { id: 'Cash', label: 'Cash', icon: Banknote },
                { id: 'Card', label: 'Card / POS', icon: CreditCard },
                { id: 'Bank', label: 'Bank / NEFT', icon: Building }
              ].map((m) => {
                const Icon = m.icon;
                const isSelected = method === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setMethod(m.id)}
                    style={{
                      padding: '10px 4px',
                      borderRadius: '8px',
                      border: isSelected ? '2px solid var(--primary)' : '1px solid #cbd5e1',
                      background: isSelected ? 'var(--primary-light)' : '#ffffff',
                      color: isSelected ? 'var(--primary-dark)' : '#475569',
                      fontWeight: isSelected ? 700 : 500,
                      fontSize: '0.82rem',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      gap: '4px',
                      cursor: 'pointer'
                    }}
                  >
                    <Icon size={18} />
                    <span>{m.label}</span>
                  </button>
                );
              })}
            </div>

            {/* COMPLETE UPI / ONLINE GATEWAY SECTION */}
            {method === 'UPI' && (
              <div style={{
                background: '#f8fafc',
                border: '1.5px solid #cbd5e1',
                borderRadius: '12px',
                padding: '14px'
              }}>
                {/* QR + Link Grid */}
                <div style={{ display: 'grid', gridTemplateColumns: 'minmax(180px, 210px) 1fr', gap: '16px', alignItems: 'center' }}>
                  {/* Left: Scannable QR */}
                  <div style={{ textAlign: 'center', background: '#fff', padding: '10px', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
                    <div style={{ display: 'flex', gap: '4px', justifyContent: 'center', marginBottom: '8px' }}>
                      {business?.upiId && (
                        <button
                          type="button"
                          className={`btn btn-small ${qrMode === 'upi' ? 'btn-primary' : 'btn-outline'}`}
                          style={{ fontSize: '0.7rem', padding: '3px 8px' }}
                          onClick={() => setQrMode('upi')}
                        >
                          UPI QR
                        </button>
                      )}
                      <button
                        type="button"
                        className={`btn btn-small ${qrMode === 'link' ? 'btn-primary' : 'btn-outline'}`}
                        style={{ fontSize: '0.7rem', padding: '3px 8px' }}
                        onClick={() => setQrMode('link')}
                      >
                        Checkout QR
                      </button>
                    </div>

                    {qrDataUrl ? (
                      <img src={qrDataUrl} alt="Payment QR" style={{ width: '165px', height: '165px', display: 'block', margin: '0 auto' }} />
                    ) : (
                      <div style={{ width: '165px', height: '165px', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto', color: '#64748b', fontSize: '0.78rem' }}>
                        {generatingLink ? 'Generating QR...' : 'Click Generate Link'}
                      </div>
                    )}

                    <div style={{ fontSize: '0.75rem', color: '#475569', marginTop: '6px' }}>
                      {qrMode === 'upi' && business?.upiId
                        ? <>UPI: <strong>{business.upiId}</strong></>
                        : 'Scan to open online checkout'}
                    </div>
                  </div>

                  {/* Right: Payment Link & Live Verification */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                    <div style={{
                      background: isWebhookReceived ? '#ecfdf5' : '#fffbeb',
                      border: `1px solid ${isWebhookReceived ? '#86efac' : '#fde68a'}`,
                      borderRadius: '8px',
                      padding: '10px 12px'
                    }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                        <span style={{ fontSize: '0.78rem', fontWeight: 700, color: isWebhookReceived ? '#065f46' : '#92400e', display: 'flex', alignItems: 'center', gap: 6 }}>
                          {isWebhookReceived ? <CheckCircle size={14} /> : <Clock size={14} />}
                          {isWebhookReceived ? 'VERIFIED: PAYMENT RECEIVED' : 'AWAITING PAYMENT CONFIRMATION'}
                        </span>
                        <button
                          type="button"
                          className="btn btn-small btn-outline"
                          style={{ padding: '3px 8px', fontSize: '0.72rem' }}
                          onClick={() => checkPaymentReceived(false)}
                          disabled={!paymentLink || checkingStatus}
                        >
                          <RefreshCw size={11} /> {checkingStatus ? 'Checking...' : 'Check Now'}
                        </button>
                      </div>
                      <div style={{ fontSize: '0.74rem', color: '#64748b', marginTop: 4 }}>
                        {isWebhookReceived
                          ? `Webhook verified (${gatewayStatus.latestWebhook?.eventId || 'settled'}).`
                          : 'Auto-checking every 3s for customer online payment via webhook.'}
                        {gatewayStatus?.checkedAt && ` Last checked: ${new Date(gatewayStatus.checkedAt).toLocaleTimeString('en-IN')}`}
                      </div>
                    </div>

                    {/* Direct Razorpay Checkout Popup (when configured) */}
                    {razorpayEnabled && !isWebhookReceived && (
                      <button
                        type="button"
                        className="btn btn-primary"
                        style={{ width: '100%' }}
                        onClick={handleCollectWithRazorpay}
                        disabled={razorpayCollecting || loading || clampedAmount < 1}
                      >
                        <CreditCard size={15} />
                        {razorpayCollecting
                          ? 'Verifying Razorpay...'
                          : `Collect ${formatCurrency(clampedAmount, currency)} via Razorpay Popup`}
                      </button>
                    )}

                    {/* Shareable Link Controls */}
                    <div style={{ background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: '8px', padding: '10px 12px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                        <span style={{ fontSize: '0.78rem', fontWeight: 700, color: '#1e40af', display: 'flex', alignItems: 'center', gap: 5 }}>
                          <Link2 size={13} /> Payment Gateway Link
                        </span>
                        {paymentLink && Number(paymentLink.amount) !== clampedAmount && clampedAmount > 0 && (
                          <button
                            type="button"
                            className="btn btn-small btn-outline"
                            style={{ padding: '2px 7px', fontSize: '0.7rem' }}
                            onClick={handleRegenerateForAmount}
                            disabled={generatingLink}
                          >
                            Update to {formatCurrency(clampedAmount, currency)}
                          </button>
                        )}
                      </div>

                      {paymentLink ? (
                        <>
                          <input
                            type="text"
                            readOnly
                            value={paymentLink.paymentUrl}
                            style={{ width: '100%', background: '#fff', fontSize: '0.78rem', padding: '6px 8px', marginBottom: 8 }}
                          />
                          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                            <button type="button" className="btn btn-small btn-primary" onClick={handleCopyLink}>
                              {linkCopied ? <><Check size={12} /> Copied</> : <><Copy size={12} /> Copy</>}
                            </button>
                            <a href={paymentLink.paymentUrl} target="_blank" rel="noreferrer" className="btn btn-small btn-secondary">
                              <ExternalLink size={12} /> Open Gateway
                            </a>
                            <button type="button" className="btn btn-small btn-sms" onClick={handleSendLinkWhatsApp}>
                              <MessageSquare size={12} /> WhatsApp
                            </button>
                          </div>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="btn btn-small btn-primary"
                          onClick={handleRegenerateForAmount}
                          disabled={generatingLink}
                        >
                          <Link2 size={12} /> {generatingLink ? 'Generating...' : 'Generate Payment Link'}
                        </button>
                      )}
                    </div>

                    {/* Direct Counter UPI Verification Input */}
                    <div>
                      <label className="form-label" style={{ fontSize: '0.75rem', marginBottom: 4 }}>
                        Direct UPI Scan? Enter UTR / Txn ID to Verify &amp; Mark Received
                      </label>
                      <input
                        type="text"
                        placeholder="e.g. 429812345678 (12-digit UTR)"
                        value={utrRef}
                        onChange={(e) => setUtrRef(e.target.value)}
                        className="form-control"
                        style={{ padding: '6px 10px', fontSize: '0.84rem', background: '#fff' }}
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Remarks / Reference */}
            <div className="form-group">
              <label className="form-label">Payment Remarks / Notes (Optional)</label>
              <input
                type="text"
                placeholder="e.g. Paid via GPay / Cheque #98213"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                className="form-control"
              />
            </div>
          </div>

          <div className="modal-footer" style={{ padding: '12px 20px', background: '#f8fafc', borderTop: '1px solid #e2e8f0' }}>
            <button
              type="button"
              className="btn btn-outline"
              onClick={onClose}
              disabled={loading}
            >
              {isWebhookReceived ? 'Close' : 'Cancel'}
            </button>

            {!isWebhookReceived && (
              <button
                type="submit"
                className="btn btn-primary"
                style={{
                  background: 'linear-gradient(180deg, #10b981 0%, #059669 100%)',
                  borderColor: '#047857',
                  boxShadow: '0 3px 0 #047857',
                  fontWeight: 800,
                  padding: '10px 18px'
                }}
                disabled={loading}
              >
                <CheckCircle size={16} />
                <span>
                  {loading
                    ? 'Recording...'
                    : method === 'UPI'
                    ? `Verify & Confirm UPI Received (${formatCurrency(clampedAmount, currency)})`
                    : `Confirm ${method} Received (${formatCurrency(clampedAmount, currency)})`}
                </span>
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
