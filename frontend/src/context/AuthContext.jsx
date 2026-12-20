import { createContext, useContext, useState } from 'react';
import api from '../api';

const AuthContext = createContext(null);

function decodeTokenFallback(token) {
  if (!token) return {};
  try {
    const payload = JSON.parse(atob(token.split('.')[1]));
    return {
      userId: payload.userId || null,
      userName: payload.userName || payload.businessName || payload.email || '',
      role: payload.role || 'OWNER'
    };
  } catch {
    return { role: 'OWNER' };
  }
}

export function AuthProvider({ children }) {
  const initialToken = localStorage.getItem('token');
  const tokenMeta = decodeTokenFallback(initialToken);

  const [token, setToken] = useState(initialToken);
  const [businessName, setBusinessName] = useState(localStorage.getItem('businessName'));
  const [email, setEmail] = useState(localStorage.getItem('email'));
  const [userId, setUserId] = useState(localStorage.getItem('userId') || tokenMeta.userId || null);
  const [userName, setUserName] = useState(localStorage.getItem('userName') || tokenMeta.userName || '');
  const [role, setRole] = useState(localStorage.getItem('role') || tokenMeta.role || 'OWNER');

  const persistSession = (data) => {
    const meta = decodeTokenFallback(data.token);
    const resolvedRole = (data.role || meta.role || 'OWNER').toUpperCase();
    const resolvedName = data.userName || meta.userName || data.businessName || data.email;
    const resolvedUserId = data.userId || meta.userId || '';

    localStorage.setItem('token', data.token);
    localStorage.setItem('businessName', data.businessName);
    localStorage.setItem('email', data.email);
    localStorage.setItem('userId', resolvedUserId);
    localStorage.setItem('userName', resolvedName);
    localStorage.setItem('role', resolvedRole);

    setToken(data.token);
    setBusinessName(data.businessName);
    setEmail(data.email);
    setUserId(resolvedUserId || null);
    setUserName(resolvedName);
    setRole(resolvedRole);
  };

  const login = async (emailInput, password) => {
    const res = await api.post('/auth/login', { email: emailInput, password });
    persistSession(res.data);
  };

  const signup = async ({ businessName: name, ownerName, email: emailInput, password, mobile }) => {
    const res = await api.post('/auth/signup', {
      businessName: name,
      ownerName,
      email: emailInput,
      password,
      mobile
    });
    persistSession(res.data);
  };

  const logout = () => {
    localStorage.removeItem('token');
    localStorage.removeItem('businessName');
    localStorage.removeItem('email');
    localStorage.removeItem('userId');
    localStorage.removeItem('userName');
    localStorage.removeItem('role');
    setToken(null);
    setBusinessName(null);
    setEmail(null);
    setUserId(null);
    setUserName('');
    setRole('OWNER');
  };

  const hasRole = (...allowedRoles) => {
    if (!allowedRoles || allowedRoles.length === 0) return true;
    return allowedRoles.map((r) => r.toUpperCase()).includes((role || '').toUpperCase());
  };

  return (
    <AuthContext.Provider
      value={{
        token,
        businessName,
        email,
        userId,
        userName,
        role,
        hasRole,
        login,
        signup,
        logout,
        isAuthenticated: !!token
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
