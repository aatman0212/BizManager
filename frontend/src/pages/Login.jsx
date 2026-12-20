import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Store, Mail, Lock, Eye, EyeOff, ArrowRight, CheckCircle2, ReceiptText, MessageSquare } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

export default function Login() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const { login } = useAuth();
  const navigate = useNavigate();

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      await login(email, password);
      navigate('/');
    } catch (err) {
      setError(err.response?.data?.message || 'Invalid email or password. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="auth-container">
      {/* Left Branding Panel */}
      <div className="auth-hero-panel">
        <div className="auth-hero-content">
          <div className="auth-brand-badge">
            <div className="brand-logo-icon">
              <Store size={20} />
            </div>
            <span className="brand-name">BizManager</span>
          </div>

          <h1 className="auth-hero-title">
            POS billing, inventory, and accounts in one workspace.
          </h1>
          <p className="auth-hero-subtitle">
            Run daily counter billing, track stock levels and supplier purchases, and follow up on pending customer dues without switching tools.
          </p>

          <div className="auth-feature-list">
            <div className="auth-feature-item">
              <div className="feature-icon-wrap"><ReceiptText size={16} /></div>
              <div>
                <strong>POS Billing &amp; GST Invoices</strong>
                <p>Issue itemized GST bills, thermal receipts, and downloadable PDF invoices.</p>
              </div>
            </div>

            <div className="auth-feature-item">
              <div className="feature-icon-wrap"><CheckCircle2 size={16} /></div>
              <div>
                <strong>Real-Time Stock Tracking</strong>
                <p>Automatic stock deductions on every sale with low-stock restock alerts.</p>
              </div>
            </div>

            <div className="auth-feature-item">
              <div className="feature-icon-wrap"><MessageSquare size={16} /></div>
              <div>
                <strong>Customer Dues &amp; Reminders</strong>
                <p>Record partial payments, generate UPI links, and send balance reminders.</p>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Right Login Form Card */}
      <div className="auth-form-panel">
        <div className="auth-card-box">
          <div className="auth-mobile-brand">
            <div className="brand-logo-icon mobile-logo-icon"><Store size={18} /></div>
            <span>BizManager</span>
          </div>
          <div className="auth-header">
            <h2>Sign in</h2>
            <p>Access your store workspace</p>
          </div>

          {error && (
            <div className="alert alert-error auth-error-alert">
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="auth-form-inputs">
            <div className="auth-field-group">
              <label className="auth-field-label">Business Email Address</label>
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

            <div className="auth-field-group">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <label className="auth-field-label">Password</label>
                <Link to="/forgot-password" className="auth-link-highlight" style={{ fontSize: '0.8rem' }}>
                  Forgot Password?
                </Link>
              </div>
              <div className="auth-input-wrapper">
                <Lock size={18} className="auth-input-icon-left" />
                <input
                  type={showPassword ? 'text' : 'password'}
                  className="auth-input-control auth-input-with-toggle"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter your password"
                  required
                />
                <button
                  type="button"
                  className="auth-password-toggle-btn"
                  onClick={() => setShowPassword(!showPassword)}
                  tabIndex={-1}
                  title={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>

            <button type="submit" className="btn btn-auth-submit" disabled={loading}>
              {loading ? (
                <span className="btn-loading-dots">Signing In...</span>
              ) : (
                <>
                  <span>Sign In</span>
                  <ArrowRight size={17} />
                </>
              )}
            </button>
          </form>

          <div className="auth-footer-note">
            Don't have a business account?{' '}
            <Link to="/signup" className="auth-link-highlight">
              Create an account
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
