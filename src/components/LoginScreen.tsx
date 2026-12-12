import { useEffect, useState } from 'react';
import { Lock, LogIn, ShieldCheck, User } from 'lucide-react';

interface LoginScreenProps {
  onAuthenticated: (token: string, username: string) => void;
}

type AuthMode = 'loading' | 'unclaimed' | 'claimed' | 'env';

export function LoginScreen({ onAuthenticated }: LoginScreenProps) {
  const [authMode, setAuthMode] = useState<AuthMode>('loading');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetch('/api/auth/status')
      .then((res) => res.json() as Promise<{ mode?: AuthMode }>)
      .then((data) => {
        if (!active) return;
        if (data.mode === 'env' || data.mode === 'claimed' || data.mode === 'unclaimed') {
          setAuthMode(data.mode);
        } else {
          setAuthMode('unclaimed');
        }
      })
      .catch(() => {
        if (active) setAuthMode('unclaimed');
      });
    return () => {
      active = false;
    };
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    const cleanUser = username.trim();
    if (cleanUser.length < 2) {
      setErrorMsg('Informe um usuário com pelo menos 2 caracteres.');
      return;
    }
    if (password.length < 4) {
      setErrorMsg('Informe uma senha com pelo menos 4 caracteres.');
      return;
    }

    setLoading(true);
    try {
      const endpoint = authMode === 'unclaimed' ? '/api/auth/setup' : '/api/auth/login';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: cleanUser, password }),
      });

      const data = (await res.json()) as {
        token?: string;
        username?: string;
        error?: string;
      };

      if (res.status === 403 && endpoint === '/api/auth/setup') {
        setAuthMode('claimed');
        const loginRes = await fetch('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: cleanUser, password }),
        });
        const loginData = (await loginRes.json()) as {
          token?: string;
          username?: string;
          error?: string;
        };
        if (loginRes.ok && loginData.token) {
          onAuthenticated(loginData.token, loginData.username || cleanUser);
          return;
        }
        setErrorMsg(loginData.error || 'Usuário ou senha incorretos.');
        return;
      }

      if (!res.ok || !data.token) {
        setErrorMsg(data.error || 'Usuário ou senha inválidos.');
        return;
      }

      onAuthenticated(data.token, data.username || cleanUser);
    } catch {
      setErrorMsg('Não foi possível conectar ao servidor. Tente novamente.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-white rounded-2xl border border-slate-200 shadow-sm p-6 sm:p-8 space-y-6">
        <div className="space-y-1.5 text-center">
          <div className="w-11 h-11 rounded-xl bg-indigo-600 text-white flex items-center justify-center mx-auto mb-3">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <h1 className="text-2xl font-extrabold tracking-tight text-slate-900">
            Prova<span className="text-indigo-600">Flash</span>
          </h1>
          <p className="text-xs sm:text-sm text-slate-500">
            {authMode === 'unclaimed'
              ? 'Primeiro acesso: informe seu usuário e senha para configurar e entrar'
              : 'Entre com seu usuário e senha de acesso'}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label
              htmlFor="login-username"
              className="block text-xs font-semibold text-slate-700 mb-1.5"
            >
              Usuário
            </label>
            <div className="relative">
              <User className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                id="login-username"
                type="text"
                autoComplete="username"
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="professor.thiago"
                className="w-full pl-10 pr-3.5 py-2.5 rounded-lg border border-slate-300 text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="login-password"
              className="block text-xs font-semibold text-slate-700 mb-1.5"
            >
              Senha
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                id="login-password"
                type="password"
                autoComplete={authMode === 'unclaimed' ? 'new-password' : 'current-password'}
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Digite sua senha"
                className="w-full pl-10 pr-3.5 py-2.5 rounded-lg border border-slate-300 text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none"
              />
            </div>
          </div>

          {errorMsg && (
            <div className="rounded-lg bg-rose-50 border border-rose-200 px-3.5 py-2.5 text-xs text-rose-800 leading-relaxed">
              {errorMsg}
            </div>
          )}

          <button
            type="submit"
            disabled={loading || authMode === 'loading'}
            className="w-full py-2.5 px-4 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-sm font-semibold flex items-center justify-center gap-2 transition-colors"
          >
            <LogIn className="w-4 h-4" />
            <span>
              {authMode === 'loading'
                ? 'Verificando...'
                : loading
                ? 'Entrando...'
                : authMode === 'unclaimed'
                ? 'Configurar e Entrar'
                : 'Entrar'}
            </span>
          </button>
        </form>
      </div>
    </div>
  );
}
