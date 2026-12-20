import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Store, Mail, ArrowRight, ArrowLeft, CheckCircle, KeyRound, ExternalLink } from 'lucide-react';
import api from '../api';

export default function ForgotPassword() {
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setResult(null);
    setLoading(true);
    try {
      const res = await api.post('/auth/forgot-password', { email });
      setResult(res.data);
    } catch (err) {
      setError(err.response?.data?.message || 'Unable to process reset request right now.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="auth-container">
      <div className="auth-hero-panel">
        <div className="auth-hero-glow"></div>
        <div className="auth-hero-content">
          <div className="auth-brand-badge">
            <div className="brand-logo-icon"><Store size={22} /></div>
            <span className="brand-name">BizManager</span>
          </div>
          <h1 className="auth-hero-title">Recover your account.</h1>
          <p className="auth-hero-subtitle">
            Password reset links are cryptographically hashed, single-use, and automatically expire after 30 minutes.
          </p>
        </div>
      </div>

      <div className="auth-form-panel">
        <div className="auth-card-box">
          <div className="auth-mobile-brand">
            <div className="brand-logo-icon mobile-logo-icon"><Store size={18} /></div>
            <span>BizManager</span>
          </div>
          <div className="auth-header">
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, marginBottom: 6, color: 'var(--primary)', fontWeight: 700, fontSize: '0.82rem' }}>
              <KeyRound size={16} /> PASSWORD RECOVERY
            </div>
            <h2>Forgot Password</h2>
            <p>Enter the email linked to your Owner, Manager, or Cashier account</p>
          </div>

          {error && (
            <div className="alert alert-error auth-error-alert">
              <span>{error}</span>
            </div>
          )}

          {result && (
            <div className="alert alert-success" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <CheckCircle size={18} />
                <span>{result.message}</span>
              </div>
              {result.devResetUrl && (
                <div style={{ width: '100%', background: '#ffffff', padding: '10px 12px', borderRadius: 8, border: '1px solid #bbf7d0', fontSize: '0.82rem' }}>
                  <strong>Local Dev Reset Link (expires in 30m):</strong>
                  <div style={{ marginTop: 6, wordBreak: 'break-all' }}>
                    <Link to={`/reset-password?token=${new URL(result.devResetUrl).searchParams.get('token')}`} className="auth-link-highlight">
                      Open Reset Password Page <ExternalLink size={12} style={{ verticalAlign: 'middle' }} />
                    </Link>
                  </div>
                </div>
              )}
            </div>
          )}

          <form onSubmit={handleSubmit} className="auth-form-inputs">
            <div className="auth-field-group">
              <label className="auth-field-label">Account Email Address</label>
              <div className="auth-input-wrapper">
                <Mail size={18} className="auth-input-icon-left" />
                <input
                  type="email"
                  className="auth-input-control"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@business.com"
                  required
                />
              </div>
            </div>

            <button type="submit" className="btn btn-auth-submit" disabled={loading}>
              <span>{loading ? 'Sending Reset Link...' : 'Send Reset Link'}</span>
              <ArrowRight size={18} />
            </button>
          </form>

          <div className="auth-footer-note">
            <Link to="/login" className="auth-link-highlight">
              <ArrowLeft size={14} style={{ verticalAlign: 'middle', marginRight: 4 }} />
              Back to Sign In
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
