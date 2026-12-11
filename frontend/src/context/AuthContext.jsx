import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';
import { apiRequest, getStoredToken, setStoredToken } from '../lib/api';

const AuthContext = createContext(null);

export function getHomeRouteForRole(role) {
  switch (role) {
    case 'SUPER_ADMIN':
      return '/master';
    case 'EVENT_ADMIN':
      return '/admin';
    case 'CASHIER':
      return '/caixa';
    case 'STALL_OPERATOR':
      return '/barraca';
    default:
      return '/login';
  }
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [appConfig, setAppConfig] = useState({ mpMockMode: false, frontendUrl: '' });
  const [loading, setLoading] = useState(true);

  const refreshProfile = useCallback(async () => {
    const token = getStoredToken();
    if (!token) {
      setUser(null);
      setLoading(false);
      return null;
    }

    try {
      const data = await apiRequest('/api/auth/me');
      setUser(data.user);
      if (data.config) setAppConfig(data.config);
      return data.user;
    } catch (_err) {
      setStoredToken(null);
      setUser(null);
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshProfile();
  }, [refreshProfile]);

  const login = async (email, password) => {
    const data = await apiRequest('/api/auth/login', {
      method: 'POST',
      auth: false,
      body: { email, password },
    });
    setStoredToken(data.token);
    setUser(data.user);
    if (data.config) setAppConfig(data.config);
    return data.user;
  };

  const register = async (payload) => {
    const data = await apiRequest('/api/auth/register', {
      method: 'POST',
      auth: false,
      body: payload,
    });
    setStoredToken(data.token);
    setUser(data.user);
    if (data.config) setAppConfig(data.config);
    return data.user;
  };

  const logout = () => {
    setStoredToken(null);
    setUser(null);
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        appConfig,
        loading,
        login,
        register,
        logout,
        refreshProfile,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth deve ser usado dentro de AuthProvider');
  }
  return ctx;
}
