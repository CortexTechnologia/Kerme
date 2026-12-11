import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, getHomeRouteForRole, useAuth } from './context/AuthContext';
import LandingPage from './pages/LandingPage';
import LoginPage from './pages/LoginPage';
import RegisterPage from './pages/RegisterPage';
import MasterPage from './pages/MasterPage';
import AdminPage from './pages/AdminPage';
import PrintCardsPage from './pages/PrintCardsPage';
import CashierPage from './pages/CashierPage';
import StallPage from './pages/StallPage';
import PublicCardPage from './pages/PublicCardPage';
import PublicMenuPage from './pages/PublicMenuPage';

function ProtectedRoute({ allowedRoles, children }) {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-wise-canvas">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-wise-forest border-t-transparent" />
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  if (allowedRoles && !allowedRoles.includes(user.role)) {
    return <Navigate to={getHomeRouteForRole(user.role)} replace />;
  }

  return children;
}

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<LandingPage />} />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/cadastro" element={<RegisterPage />} />

          {/* Participante Público — Sem Login */}
          <Route path="/c/:publicToken" element={<PublicCardPage />} />
          <Route path="/c/:publicToken/cardapio" element={<PublicMenuPage />} />

          {/* 1. SUPER_ADMIN (/master) */}
          <Route
            path="/master"
            element={
              <ProtectedRoute allowedRoles={['SUPER_ADMIN']}>
                <MasterPage />
              </ProtectedRoute>
            }
          />

          {/* 2. EVENT_ADMIN (/admin + impressão A4 de cartões) */}
          <Route
            path="/admin"
            element={
              <ProtectedRoute allowedRoles={['EVENT_ADMIN', 'SUPER_ADMIN']}>
                <AdminPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin/events/:eventId/print-cards"
            element={
              <ProtectedRoute allowedRoles={['EVENT_ADMIN', 'SUPER_ADMIN']}>
                <PrintCardsPage />
              </ProtectedRoute>
            }
          />

          {/* 3. CASHIER (/caixa) */}
          <Route
            path="/caixa"
            element={
              <ProtectedRoute
                allowedRoles={['CASHIER', 'EVENT_ADMIN', 'SUPER_ADMIN']}
              >
                <CashierPage />
              </ProtectedRoute>
            }
          />

          {/* 4. STALL_OPERATOR (/barraca) */}
          <Route
            path="/barraca"
            element={
              <ProtectedRoute
                allowedRoles={['STALL_OPERATOR', 'EVENT_ADMIN', 'SUPER_ADMIN']}
              >
                <StallPage />
              </ProtectedRoute>
            }
          />

          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  );
}
