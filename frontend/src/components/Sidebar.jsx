import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  LayoutDashboard,
  Users,
  Package,
  Receipt,
  History,
  Settings as SettingsIcon,
  LogOut,
  Store,
  AlertTriangle,
  Truck,
  TrendingDown,
  BarChart3,
  Menu,
  X
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import api from '../api';

export default function Sidebar() {
  const { businessName, userName, role, hasRole, logout } = useAuth();
  const isManagerOrOwner = hasRole('OWNER', 'MANAGER');
  const navigate = useNavigate();
  const location = useLocation();
  const [lowStockCount, setLowStockCount] = useState(0);
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => {
    api
      .get('/sales/dashboard/stats')
      .then((res) => {
        if (res.data?.lowStockCount !== undefined) {
          setLowStockCount(res.data.lowStockCount);
        }
      })
      .catch(() => {});
  }, []);

  // Close mobile navigation drawer automatically on route change or Escape
  useEffect(() => {
    setMobileOpen(false);
  }, [location.pathname, location.search]);

  useEffect(() => {
    if (!mobileOpen) return;
    const handleKey = (e) => {
      if (e.key === 'Escape') setMobileOpen(false);
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [mobileOpen]);

  const handleLogout = () => {
    setMobileOpen(false);
    logout();
    navigate('/login');
  };

  const searchParams = new URLSearchParams(location.search);
  const currentTab = searchParams.get('tab');

  const isDashboardActive = location.pathname === '/';
  const isPosActive = location.pathname === '/sales' && currentTab !== 'history';
  const isHistoryActive = location.pathname === '/sales' && currentTab === 'history';
  const isProductsActive = location.pathname === '/products';
  const isSuppliersActive = location.pathname === '/suppliers';
  const isCustomersActive = location.pathname === '/customers';
  const isExpensesActive = location.pathname === '/expenses';
  const isReportsActive = location.pathname === '/reports';
  const isSettingsActive = location.pathname === '/settings';

  const linkClass = (isActive) => 'sidebar-link' + (isActive ? ' active' : '');

  return (
    <>
      {/* Mobile Compact Header */}
      <header className="mobile-topbar">
        <div className="mobile-topbar-brand">
          <div className="brand-logo-icon mobile-logo-icon">
            <Store size={18} />
          </div>
          <div className="mobile-topbar-titles">
            <span className="mobile-topbar-title">BizManager</span>
            {businessName && <span className="mobile-topbar-sub">{businessName}</span>}
          </div>
        </div>
        <button
          type="button"
          className="mobile-menu-btn"
          onClick={() => setMobileOpen((prev) => !prev)}
          aria-label={mobileOpen ? 'Close navigation menu' : 'Open navigation menu'}
          aria-expanded={mobileOpen}
        >
          {mobileOpen ? <X size={20} /> : <Menu size={20} />}
        </button>
      </header>

      {mobileOpen && (
        <div
          className="mobile-sidebar-backdrop"
          onClick={() => setMobileOpen(false)}
          aria-hidden="true"
        />
      )}

      <aside className={`sidebar ${mobileOpen ? 'sidebar-mobile-open' : ''}`}>
        <div className="sidebar-brand">
          <div className="brand-logo-icon">
            <Store size={20} />
          </div>
          <div className="brand-text">
            <span className="brand-title">BizManager</span>
          </div>
          <button
            type="button"
            className="sidebar-close-btn"
            onClick={() => setMobileOpen(false)}
            aria-label="Close navigation menu"
          >
            <X size={18} />
          </button>
        </div>

        <nav className="sidebar-nav">
          <div className="nav-section-label">MAIN</div>
          <Link to="/" className={linkClass(isDashboardActive)}>
            <LayoutDashboard size={18} />
            <span>Dashboard</span>
          </Link>

          <Link to="/sales" className={linkClass(isPosActive)}>
            <Receipt size={18} />
            <span>POS &amp; Billing</span>
          </Link>

          <Link to="/sales?tab=history" className={linkClass(isHistoryActive)}>
            <History size={18} />
            <span>Selling History</span>
          </Link>

          <div className="nav-section-label">MANAGEMENT</div>
          <Link to="/products" className={linkClass(isProductsActive)}>
            <Package size={18} />
            <span>Stock / Inventory</span>
            {lowStockCount > 0 && (
              <span className="sidebar-badge-warning" title={`${lowStockCount} items at low stock`}>
                <AlertTriangle size={11} /> {lowStockCount}
              </span>
            )}
          </Link>

          {isManagerOrOwner && (
            <Link to="/suppliers" className={linkClass(isSuppliersActive)}>
              <Truck size={18} />
              <span>Suppliers &amp; PO</span>
            </Link>
          )}

          <Link to="/customers" className={linkClass(isCustomersActive)}>
            <Users size={18} />
            <span>Customers &amp; SMS</span>
          </Link>

          {isManagerOrOwner && (
            <>
              <div className="nav-section-label">FINANCIALS</div>
              <Link to="/expenses" className={linkClass(isExpensesActive)}>
                <TrendingDown size={18} />
                <span>Expense Tracker</span>
              </Link>

              <Link to="/reports" className={linkClass(isReportsActive)}>
                <BarChart3 size={18} />
                <span>Reports &amp; P&amp;L</span>
              </Link>

              <div className="nav-section-label">PREFERENCES</div>
              <Link to="/settings" className={linkClass(isSettingsActive)}>
                <SettingsIcon size={18} />
                <span>Business Settings</span>
              </Link>
            </>
          )}
        </nav>

        <div className="sidebar-footer">
          <div className="sidebar-business">
            <div className="sidebar-business-avatar">{(userName || businessName)?.charAt(0).toUpperCase() || 'B'}</div>
            <div className="sidebar-business-meta">
              <div className="sidebar-business-name" title={businessName}>{userName || businessName}</div>
              <div className="sidebar-business-plan">{businessName} • {role}</div>
            </div>
          </div>
          <button onClick={handleLogout} className="sidebar-logout" title="Sign out of BizManager">
            <LogOut size={16} />
            <span>Logout</span>
          </button>
        </div>
      </aside>
    </>
  );
}
