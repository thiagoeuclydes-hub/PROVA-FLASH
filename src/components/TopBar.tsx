import { LogIn, LogOut } from 'lucide-react';
import type { AppTab } from '../types';

interface TopBarProps {
  activeTab: AppTab;
  onSelectTab: (tab: AppTab) => void;
  userLabel: string | null;
  onRequireLogin: () => void;
  onSignOut: () => void;
}

const NAV_ITEMS: { id: AppTab; label: string }[] = [
  { id: 'criar', label: 'Gabarito & Cartão' },
  { id: 'corrigir', label: 'Corrigir Prova' },
  { id: 'resultados', label: 'Resultados' },
  { id: 'ajuda', label: 'Guia Rápido' },
];

export function TopBar({
  activeTab,
  onSelectTab,
  userLabel,
  onRequireLogin,
  onSignOut,
}: TopBarProps) {
  return (
    <header className="bg-white border-b border-slate-200 sticky top-0 z-30">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-6">
        {/* Zone 1: Brand wordmark */}
        <button
          type="button"
          onClick={() => onSelectTab('criar')}
          className="text-lg font-extrabold tracking-tight text-slate-900 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-indigo-600 rounded"
        >
          Prova<span className="text-indigo-600">Flash</span>
        </button>

        {/* Zone 2: 4 single-line navigation links */}
        <nav aria-label="Navegação principal" className="hidden md:flex items-center gap-6">
          {NAV_ITEMS.map((item) => {
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectTab(item.id)}
                className={`py-2 text-sm font-semibold whitespace-nowrap shrink-0 border-b-2 transition-colors ${
                  isActive
                    ? 'border-indigo-600 text-indigo-600'
                    : 'border-transparent text-slate-600 hover:text-slate-900'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: 1 primary auth/sync action */}
        <div className="flex items-center shrink-0">
          {userLabel ? (
            <button
              type="button"
              onClick={onSignOut}
              title={`Conectado como ${userLabel} — clique para sair`}
              className="px-4 py-2 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs sm:text-sm font-semibold flex items-center gap-2 whitespace-nowrap shrink-0 transition-colors"
            >
              <span className="hidden sm:inline max-w-[160px] truncate">{userLabel}</span>
              <LogOut className="w-4 h-4 text-slate-600 shrink-0" />
              <span className="sm:hidden">Sair</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onRequireLogin}
              className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs sm:text-sm font-semibold flex items-center gap-2 whitespace-nowrap shrink-0 transition-colors"
            >
              <LogIn className="w-4 h-4 shrink-0" />
              <span>Entrar</span>
            </button>
          )}
        </div>
      </div>

      {/* Mobile tab strip */}
      <nav
        aria-label="Navegação móvel"
        className="md:hidden flex items-center overflow-x-auto border-t border-slate-100 px-2"
      >
        {NAV_ITEMS.map((item) => {
          const isActive = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectTab(item.id)}
              className={`flex-1 py-2.5 px-3 text-xs font-semibold whitespace-nowrap shrink-0 border-b-2 transition-colors ${
                isActive
                  ? 'border-indigo-600 text-indigo-600'
                  : 'border-transparent text-slate-500 hover:text-slate-900'
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </nav>
    </header>
  );
}
