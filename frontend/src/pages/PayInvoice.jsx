import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import QRCode from 'qrcode';
import {
  Store,
  CheckCircle,
  AlertCircle,
  ShieldCheck,
  QrCode,
  CreditCard,
  Building,
  Receipt,
  ExternalLink
} from 'lucide-react';
import api from '../api';
import { formatCurrency, getUpiPaymentUrl } from '../utils/pdfGenerator';
import { openRazorpayCheckout } from '../utils/razorpay';

export default function PayInvoice() {
  const { linkToken } = useParams();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [method, setMethod] = useState('UPI');
  const [payAmount, setPayAmount] = useState('');
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [paying, setPaying] = useState(false);
  const [receipt, setReceipt] = useState(null);

  const loadLink = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api.get(`/payments/public/${linkToken}`);
      setData(res.data);
      setPayAmount(String(res.data.invoice?.balance || 0));
    } catch (err) {
      setError(err.response?.data?.message || 'Payment link not found or expired.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadLink();
  }, [linkToken]);

  useEffect(() => {
    if (!data?.invoice || !data?.business?.upiId || Number(data.invoice.balance) <= 0) {
      setQrDataUrl('');
      return;
    }
    const amt = Number(payAmount) > 0 ? Math.min(Number(payAmount), Number(data.invoice.balance)) : Number(data.invoice.balance);
    const upiUrl = getUpiPaymentUrl({ ...data.invoice, balance: amt, grandTotal: amt }, data.business);
    if (upiUrl) {
      QRCode.toDataURL(upiUrl, { width: 200, margin: 1 }).then(setQrDataUrl).catch(() => setQrDataUrl(''));
    }
  }, [data, payAmount]);

  const handlePay = async () => {
    if (!data?.invoice) return;
    setPaying(true);
    setError('');
    try {
      const amt = Number(payAmount) > 0 ? Number(payAmount) : Number(data.invoice.balance);
      const res = await api.post(`/payments/public/${linkToken}/checkout`, {
        method,
        amount: amt
      });
      setReceipt(res.data);
      await loadLink();
    } catch (err) {
      setError(err.response?.data?.message || 'Payment could not be completed.');
    } finally {
      setPaying(false);
    }
  };

  const handleRazorpayPay = async () => {
    if (!data?.invoice) return;
    setPaying(true);
    setError('');
    try {
      const amt = Number(payAmount) > 0 ? Math.min(Number(payAmount), Number(data.invoice.balance)) : Number(data.invoice.balance);
      const orderRes = await api.post(`/payments/public/${linkToken}/razorpay-order`, { amount: amt });
      const order = orderRes.data;

      const rzpResponse = await openRazorpayCheckout({
        keyId: order.keyId,
        orderId: order.orderId,
        amountPaise: order.amount,
        currency: order.currency,
        businessName: data.business?.businessName || 'BizManager Store',
        description: `Invoice #${data.invoice.invoiceNumber}`,
        prefill: {
          name: data.invoice.customerName
        },
        notes: {
          invoiceNumber: data.invoice.invoiceNumber,
          linkToken
        }
      });

      const verifyRes = await api.post(`/payments/public/${linkToken}/razorpay-verify`, {
        ...rzpResponse,
        amount: order.amountRupees,
        method: method || 'Razorpay'
      });

      setReceipt(verifyRes.data);
      await loadLink();
    } catch (err) {
      if (!err?.cancelled) {
        setError(err.response?.data?.message || err.message || 'Razorpay payment could not be completed.');
      }
    } finally {
      setPaying(false);
    }
  };

  if (loading) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#f1f5f9', padding: 24 }}>
        <div className="settings-card" style={{ maxWidth: 460, width: '100%', textAlign: 'center', padding: 32 }}>
          Loading invoice payment details...
        </div>
      </div>
    );
  }

  if (error && !data) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#f1f5f9', padding: 24 }}>
        <div className="settings-card" style={{ maxWidth: 460, width: '100%', textAlign: 'center', padding: 32 }}>
          <AlertCircle size={36} className="text-danger" style={{ marginBottom: 12 }} />
          <h3>Invalid Payment Link</h3>
          <p className="muted">{error}</p>
        </div>
      </div>
    );
  }

  const { business, invoice, link, demoCheckoutEnabled = true, razorpayEnabled = false } = data;
  const currency = business.currency || '₹';
  const isPaid = Number(invoice.balance) <= 0;
  const hasRazorpayUrl = link?.provider === 'razorpay' && Boolean(link?.paymentUrl);

  return (
    <div style={{ minHeight: '100vh', background: 'linear-gradient(135deg, #f8fafc 0%, #e2e8f0 100%)', padding: '32px 16px' }}>
      <div style={{ maxWidth: 720, margin: '0 auto', background: '#fff', borderRadius: 16, boxShadow: '0 12px 32px rgba(15, 23, 42, 0.08)', overflow: 'hidden', border: '1px solid #e2e8f0' }}>
        {/* Header */}
        <div style={{ background: '#0f172a', color: '#fff', padding: '22px 26px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <div style={{ width: 42, height: 42, borderRadius: 10, background: 'rgba(59,130,246,0.2)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <Store size={22} color="#60a5fa" />
            </div>
            <div>
              <h2 style={{ margin: 0, fontSize: '1.2rem', color: '#fff' }}>{business.businessName}</h2>
              <div style={{ fontSize: '0.82rem', color: '#94a3b8' }}>
                {business.mobile && `Phone: ${business.mobile}`}
                {business.gstin && ` • GSTIN: ${business.gstin}`}
              </div>
            </div>
          </div>
          <div style={{ textAlign: 'right' }}>
            <div style={{ fontSize: '0.75rem', color: '#94a3b8', textTransform: 'uppercase', letterSpacing: 1 }}>Invoice</div>
            <div style={{ fontSize: '1.05rem', fontWeight: 700 }}>#{invoice.invoiceNumber}</div>
          </div>
        </div>

        <div style={{ padding: 26 }}>
          {receipt && (
            <div className="alert alert-success mb-4" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <CheckCircle size={18} />
              <div>
                <strong>Payment Verified & Settled!</strong>
                <div style={{ fontSize: '0.85rem' }}>
                  Ref: <code>{receipt.log?.gatewayRef}</code> • Webhook Event: <code>{receipt.log?.eventId}</code> (HMAC-SHA256 Verified)
                </div>
              </div>
            </div>
          )}

          {error && <div className="alert alert-error mb-3">{error}</div>}

          {/* Summary Bar */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12, marginBottom: 22 }}>
            <div style={{ background: '#f8fafc', padding: 14, borderRadius: 10, border: '1px solid #e2e8f0' }}>
              <div className="muted" style={{ fontSize: '0.78rem' }}>Billed To</div>
              <div style={{ fontWeight: 700, marginTop: 4 }}>{invoice.customerName}</div>
            </div>
            <div style={{ background: '#f8fafc', padding: 14, borderRadius: 10, border: '1px solid #e2e8f0' }}>
              <div className="muted" style={{ fontSize: '0.78rem' }}>Invoice Total</div>
              <div style={{ fontWeight: 700, marginTop: 4 }}>{formatCurrency(invoice.grandTotal, currency)}</div>
            </div>
            <div style={{ background: isPaid ? '#ecfdf5' : '#fef2f2', padding: 14, borderRadius: 10, border: `1px solid ${isPaid ? '#a7f3d0' : '#fecaca'}` }}>
              <div className="muted" style={{ fontSize: '0.78rem' }}>{isPaid ? 'Status' : 'Balance Due'}</div>
              <div style={{ fontWeight: 800, marginTop: 4, color: isPaid ? '#059669' : '#dc2626', fontSize: '1.1rem' }}>
                {isPaid ? 'PAID IN FULL' : formatCurrency(invoice.balance, currency)}
              </div>
            </div>
          </div>

          {/* Items Table */}
          <div className="table-responsive mb-4">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Item</th>
                  <th className="text-center">Qty</th>
                  <th className="text-right">Rate</th>
                  <th className="text-right">Total</th>
                </tr>
              </thead>
              <tbody>
                {(invoice.items || []).map((item, i) => (
                  <tr key={i}>
                    <td><strong>{item.productName}</strong></td>
                    <td className="text-center">{item.quantity}</td>
                    <td className="text-right">{formatCurrency(item.unitPrice, currency)}</td>
                    <td className="text-right font-bold">{formatCurrency(item.total || item.quantity * item.unitPrice, currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Checkout Box or Paid Receipt */}
          {isPaid ? (
            <div style={{ background: '#ecfdf5', border: '1px solid #a7f3d0', borderRadius: 12, padding: 20, textAlign: 'center' }}>
              <CheckCircle size={32} color="#059669" />
              <h3 style={{ margin: '8px 0 4px', color: '#065f46' }}>Thank You! This invoice is paid.</h3>
              <p className="muted" style={{ margin: 0 }}>
                Total Settled: <strong>{formatCurrency(invoice.amountPaid, currency)}</strong>
                {link.paidAt && ` • Paid on ${new Date(link.paidAt).toLocaleString('en-IN')}`}
              </p>
            </div>
          ) : (
            <div style={{ background: '#f8fafc', border: '1px solid #cbd5e1', borderRadius: 12, padding: 20 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, flexWrap: 'wrap', gap: 8 }}>
                <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Receipt size={18} /> Complete Online Payment
                </h3>
                <span className="badge badge-info">
                  <ShieldCheck size={12} />{' '}
                  {razorpayEnabled
                    ? 'Razorpay Secured Checkout'
                    : demoCheckoutEnabled
                    ? 'Demo Mode Checkout'
                    : hasRazorpayUrl
                    ? 'Razorpay Verified Checkout'
                    : 'Direct UPI Verification'}
                </span>
              </div>

              {razorpayEnabled ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label className="form-label">Amount to Pay ({currency})</label>
                    <input
                      type="number"
                      step="any"
                      min="1"
                      max={invoice.balance}
                      value={payAmount}
                      onChange={(e) => setPayAmount(e.target.value)}
                    />
                  </div>

                  <button
                    type="button"
                    className="btn btn-primary"
                    style={{ width: '100%', padding: '12px 18px', fontWeight: 700, fontSize: '1rem' }}
                    onClick={handleRazorpayPay}
                    disabled={paying}
                  >
                    {paying
                      ? 'Verifying Razorpay Payment...'
                      : `Pay ${formatCurrency(Math.min(Number(payAmount) || invoice.balance, invoice.balance), currency)} via Razorpay (UPI / Card / NetBanking)`}
                  </button>

                  {qrDataUrl && (
                    <div style={{ textAlign: 'center', padding: 14, background: '#fff', borderRadius: 10, border: '1px solid #e2e8f0' }}>
                      <img src={qrDataUrl} alt="UPI QR" style={{ width: 160, height: 160 }} />
                      <div className="muted" style={{ fontSize: '0.8rem', marginTop: 6 }}>
                        Or scan store UPI QR ({business.upiId}) directly
                      </div>
                    </div>
                  )}
                </div>
              ) : demoCheckoutEnabled ? (
                <>
                  <div className="form-grid" style={{ marginBottom: 16 }}>
                    <div className="form-group">
                      <label className="form-label">Amount to Pay ({currency})</label>
                      <input
                        type="number"
                        step="any"
                        min="1"
                        max={invoice.balance}
                        value={payAmount}
                        onChange={(e) => setPayAmount(e.target.value)}
                      />
                    </div>
                    <div className="form-group">
                      <label className="form-label">Payment Method</label>
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        {[
                          { id: 'UPI', label: 'UPI / QR', icon: QrCode },
                          { id: 'Card', label: 'Card', icon: CreditCard },
                          { id: 'NetBanking', label: 'NetBanking', icon: Building }
                        ].map(({ id, label, icon: Icon }) => (
                          <button
                            key={id}
                            type="button"
                            className={`btn btn-small ${method === id ? 'btn-primary' : 'btn-outline'}`}
                            onClick={() => setMethod(id)}
                          >
                            <Icon size={14} /> {label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  {method === 'UPI' && qrDataUrl && (
                    <div style={{ textAlign: 'center', padding: 14, background: '#fff', borderRadius: 10, border: '1px solid #e2e8f0', marginBottom: 16 }}>
                      <img src={qrDataUrl} alt="UPI QR" style={{ width: 170, height: 170 }} />
                      <div className="muted" style={{ fontSize: '0.82rem', marginTop: 6 }}>
                        Scan with any UPI app ({business.upiId}) or test payment settlement below
                      </div>
                    </div>
                  )}

                  <button
                    type="button"
                    className="btn btn-primary"
                    style={{ width: '100%', padding: '12px 18px', fontWeight: 700, fontSize: '1rem' }}
                    onClick={handlePay}
                    disabled={paying}
                  >
                    {paying
                      ? 'Processing & Verifying Webhook...'
                      : `Simulate ${formatCurrency(Math.min(Number(payAmount) || invoice.balance, invoice.balance), currency)} via ${method} (Demo)`}
                  </button>
                </>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                  {hasRazorpayUrl && (
                    <a
                      href={link.paymentUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn btn-primary"
                      style={{ width: '100%', padding: '12px 18px', fontWeight: 700, fontSize: '1rem' }}
                    >
                      Pay {formatCurrency(link.amount || invoice.balance, currency)} via Razorpay <ExternalLink size={16} />
                    </a>
                  )}

                  {qrDataUrl ? (
                    <div style={{ textAlign: 'center', padding: 16, background: '#fff', borderRadius: 10, border: '1px solid #e2e8f0' }}>
                      <img src={qrDataUrl} alt="UPI QR" style={{ width: 180, height: 180 }} />
                      <div style={{ fontWeight: 600, marginTop: 8 }}>UPI ID: {business.upiId}</div>
                      <div className="muted" style={{ fontSize: '0.82rem', marginTop: 4 }}>
                        Scan with any UPI app to pay {formatCurrency(invoice.balance, currency)}. After paying, share the UTR / reference number with {business.businessName}.
                      </div>
                    </div>
                  ) : !hasRazorpayUrl ? (
                    <div className="alert alert-warning">
                      <AlertCircle size={16} />
                      <span>Online payment gateway is not configured yet. Please contact {business.businessName} {business.mobile ? `(${business.mobile})` : ''} to complete this payment.</span>
                    </div>
                  ) : null}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
