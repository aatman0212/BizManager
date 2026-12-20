import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Store, Lock, Eye, EyeOff, ArrowRight, CheckCircle, KeyRound } from 'lucide-react';
import api from '../api';

export default function ResetPassword() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const token = searchParams.get('token') || '';

  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');

    if (!token) {
      setError('Missing reset token. Please request a new password reset link.');
      return;
    }
    if (newPassword.length < 6) {
      setError('Password must be at least 6 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setLoading(true);
    try {
      const res = await api.post('/auth/reset-password', { token, newPassword });
      setSuccess(res.data.message || 'Password reset successful!');
      setTimeout(() => navigate('/login'), 1800);
    } catch (err) {
      setError(err.response?.data?.message || 'Reset link is invalid or expired.');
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
          <h1 className="auth-hero-title">Set a new password.</h1>
          <p className="auth-hero-subtitle">
            This reset link is valid for one use only and will automatically invalidate once your password is updated.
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
              <KeyRound size={16} /> NEW PASSWORD
            </div>
            <h2>Reset Password</h2>
            <p>Choose a strong new password for your BizManager account</p>
          </div>

          {error && (
            <div className="alert alert-error auth-error-alert">
              <span>{error}</span>
            </div>
          )}

          {success && (
            <div className="alert alert-success">
              <CheckCircle size={18} />
              <span>{success} Redirecting to login...</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="auth-form-inputs">
            <div className="auth-field-group">
              <label className="auth-field-label">New Password (min 6 chars)</label>
              <div className="auth-input-wrapper">
                <Lock size={18} className="auth-input-icon-left" />
                <input
                  type={showPassword ? 'text' : 'password'}
                  className="auth-input-control auth-input-with-toggle"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="Enter new password"
                  minLength={6}
                  required
                />
                <button
                  type="button"
                  className="auth-password-toggle-btn"
                  onClick={() => setShowPassword(!showPassword)}
                  tabIndex={-1}
                >
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>

            <div className="auth-field-group">
              <label className="auth-field-label">Confirm New Password</label>
              <div className="auth-input-wrapper">
                <Lock size={18} className="auth-input-icon-left" />
                <input
                  type={showPassword ? 'text' : 'password'}
                  className="auth-input-control"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter new password"
                  minLength={6}
                  required
                />
              </div>
            </div>

            <button type="submit" className="btn btn-auth-submit" disabled={loading || Boolean(success)}>
              <span>{loading ? 'Updating Password...' : 'Update Password'}</span>
              <ArrowRight size={18} />
            </button>
          </form>

          <div className="auth-footer-note">
            Need a new link?{' '}
            <Link to="/forgot-password" className="auth-link-highlight">
              Request Password Reset
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
