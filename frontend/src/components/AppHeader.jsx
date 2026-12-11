import React from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { LogOut, ShieldCheck, Store, Wallet, LayoutDashboard } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import KermeLogo from './KermeLogo';

const ROLE_LABELS = {
  SUPER_ADMIN: 'Master Cortex',
  EVENT_ADMIN: 'Tesouraria',
  CASHIER: 'Caixa Físico',
  STALL_OPERATOR: 'Barraca',
};

export default function AppHeader({ subtitle }) {
  const { user, appConfig, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const handleLogout = () => {
    logout();
    navigate('/login');
  };

  if (!user) return null;

  return (
    <header className="no-print sticky top-0 z-30 bg-wise-forest text-white border-b border-wise-forest-soft">
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
        <div className="flex items-center gap-3 min-w-0">
          <KermeLogo className="h-10 w-10 shrink-0" />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="font-extrabold tracking-tight text-base text-white">
                Cortex<span className="text-wise-lime">Kerme</span>
              </span>
              <span className="rounded-full bg-wise-forest-soft px-2.5 py-0.5 text-[11px] font-bold text-wise-lime">
                {ROLE_LABELS[user.role] || user.role}
              </span>
              {appConfig?.mpMockMode && (
                <span className="hidden sm:inline-block rounded-full border border-wise-lime/40 px-2 py-0.5 text-[10px] font-bold tracking-wide text-wise-lime">
                  SANDBOX
                </span>
              )}
            </div>
            <p className="truncate text-xs text-white/75">
              {subtitle || user.organization?.name || user.name}
            </p>
          </div>
        </div>

        <nav className="flex items-center gap-1.5 sm:gap-2" aria-label="Navegação principal">
          {user.role === 'SUPER_ADMIN' && (
            <>
              <Link
                to="/master"
                className={`hidden md:inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-bold transition ${
                  location.pathname.startsWith('/master')
                    ? 'bg-wise-lime text-wise-forest'
                    : 'text-white/85 hover:bg-wise-forest-hover'
                }`}
              >
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                Master
              </Link>
              <Link
                to="/admin"
                className={`hidden md:inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-bold transition ${
                  location.pathname.startsWith('/admin')
                    ? 'bg-wise-lime text-wise-forest'
                    : 'text-white/85 hover:bg-wise-forest-hover'
                }`}
              >
                <LayoutDashboard className="h-3.5 w-3.5" aria-hidden="true" />
                Eventos
              </Link>
            </>
          )}

          {user.role === 'EVENT_ADMIN' && (
            <>
              <Link
                to="/admin"
                className={`hidden md:inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-bold transition ${
                  location.pathname === '/admin'
                    ? 'bg-wise-lime text-wise-forest'
                    : 'text-white/85 hover:bg-wise-forest-hover'
                }`}
              >
                <LayoutDashboard className="h-3.5 w-3.5" aria-hidden="true" />
                Painel
              </Link>
              <Link
                to="/caixa"
                className={`hidden md:inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-bold transition ${
                  location.pathname === '/caixa'
                    ? 'bg-wise-lime text-wise-forest'
                    : 'text-white/85 hover:bg-wise-forest-hover'
                }`}
              >
                <Wallet className="h-3.5 w-3.5" aria-hidden="true" />
                Caixa
              </Link>
              <Link
                to="/barraca"
                className={`hidden md:inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-bold transition ${
                  location.pathname === '/barraca'
                    ? 'bg-wise-lime text-wise-forest'
                    : 'text-white/85 hover:bg-wise-forest-hover'
                }`}
              >
                <Store className="h-3.5 w-3.5" aria-hidden="true" />
                Barraca
              </Link>
            </>
          )}

          <span className="hidden lg:inline text-xs font-medium text-white/80 mr-1">
            {user.name}
          </span>

          <button
            type="button"
            onClick={handleLogout}
            aria-label="Sair da conta"
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full border border-white/25 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-white hover:text-wise-forest transition"
          >
            <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">Sair</span>
          </button>
        </nav>
      </div>
    </header>
  );
}
