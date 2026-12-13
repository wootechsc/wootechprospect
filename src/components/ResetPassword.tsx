import React, { useEffect, useState } from 'react';
import { Check, Eye, EyeOff, Lock, ShieldCheck } from 'lucide-react';
import { WootechLogo } from './WootechLogo';

/**
 * Página pública /redefinir-senha?token=... — link único gerado pela operação.
 * Valida o token sem consumi-lo; a senha nova é definida aqui, direto na tela.
 */
export const ResetPassword: React.FC = () => {
  const [token] = useState(() => new URLSearchParams(window.location.search).get('token') || '');
  const [checking, setChecking] = useState(true);
  const [linkError, setLinkError] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPwd, setShowPwd] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/auth/reset-password/validate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token }),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(json.error || 'Link de redefinição inválido ou expirado.');
        if (!cancelled) setChecking(false);
      } catch (err) {
        if (!cancelled) {
          setLinkError(err instanceof Error ? err.message : 'Link de redefinição inválido ou expirado.');
          setChecking(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (password.length < 8 || !/[A-Za-zÀ-ÿ]/.test(password) || !/\d/.test(password)) {
      return setError('A senha precisa ter pelo menos 8 caracteres, com letras e números.');
    }
    if (password !== confirmPassword) return setError('As senhas não coincidem.');
    setBusy(true);
    try {
      const res = await fetch('/api/auth/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, newPassword: password }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || `Erro HTTP ${res.status}`);
      setDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao redefinir a senha.');
    } finally {
      setBusy(false);
    }
  };

  const inputStyle: React.CSSProperties = {
    width: '100%',
    padding: '12px 14px',
    borderRadius: 10,
    border: '1px solid #D0D5DD',
    fontSize: 15,
    outline: 'none',
    boxSizing: 'border-box',
    background: '#FFFFFF',
    color: '#171717',
  };
  const labelStyle: React.CSSProperties = { fontSize: 13, fontWeight: 600, color: '#344054', marginBottom: 6, display: 'block' };

  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'grid',
        placeItems: 'center',
        background: 'radial-gradient(circle at 18% 15%, rgba(255, 121, 0, 0.22) 0%, transparent 45%), #0E1015',
        padding: '32px 16px',
        boxSizing: 'border-box',
        fontFamily: "var(--fonte-texto, 'Inter', system-ui, sans-serif)",
      }}
    >
      <div style={{ width: '100%', maxWidth: 420, background: '#FFFFFF', borderRadius: 16, padding: '36px 32px', boxSizing: 'border-box' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 24 }}>
          <WootechLogo variant="horizontal" size={34} subtitle="PROSPECT" />
          <span
            style={{
              display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11.5, fontWeight: 600,
              padding: '5px 11px', borderRadius: 999, background: 'rgba(255, 121, 0, 0.12)',
              border: '1px solid rgba(255, 121, 0, 0.35)', color: '#B54708',
            }}
          >
            <ShieldCheck size={13} /> Ambiente Seguro
          </span>
        </div>

        <h1 style={{ fontSize: 24, fontWeight: 800, letterSpacing: '-0.025em', color: '#171717', marginBottom: 6 }}>
          Redefinir senha
        </h1>

        {checking ? (
          <p style={{ fontSize: 14, color: '#667085' }}>Verificando o link seguro...</p>
        ) : linkError ? (
          <>
            <div role="alert" style={{ background: '#FEF3F2', border: '1px solid #FECDCA', color: '#B42318', borderRadius: 10, padding: '12px 14px', fontSize: 14, marginBottom: 16 }}>
              {linkError}
            </div>
            <a href="/" style={{ color: '#FF7900', fontWeight: 700, fontSize: 14, textDecoration: 'none' }}>
              Voltar para o login
            </a>
          </>
        ) : done ? (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, background: '#ECFDF3', border: '1px solid #ABEFC6', color: '#067647', borderRadius: 10, padding: '12px 14px', fontSize: 14, marginBottom: 16 }}>
              <Check size={16} /> Senha redefinida. Todas as sessões antigas foram encerradas.
            </div>
            <a
              href="/"
              style={{
                display: 'block', textAlign: 'center', background: '#FF7900', color: '#FFFFFF',
                fontWeight: 700, fontSize: 15, padding: '13px 16px', borderRadius: 10, textDecoration: 'none',
              }}
            >
              Entrar com a senha nova
            </a>
          </>
        ) : (
          <>
            <p style={{ fontSize: 14, color: '#667085', marginBottom: 20 }}>
              Escolha a senha nova da sua conta. Este link vale uma única vez e expira em poucos minutos.
            </p>
            {error && (
              <div role="alert" style={{ background: '#FEF3F2', border: '1px solid #FECDCA', color: '#B42318', borderRadius: 10, padding: '12px 14px', fontSize: 14, marginBottom: 16 }}>
                {error}
              </div>
            )}
            <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div>
                <label htmlFor="reset-password" style={labelStyle}>Senha nova</label>
                <div style={{ position: 'relative' }}>
                  <input
                    id="reset-password"
                    type={showPwd ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    style={{ ...inputStyle, paddingRight: 44 }}
                    placeholder="Mínimo 8 caracteres, com letras e números"
                  />
                  <button
                    type="button"
                    aria-label={showPwd ? 'Ocultar senha' : 'Mostrar senha'}
                    onClick={() => setShowPwd((v) => !v)}
                    style={{
                      position: 'absolute', right: 6, top: '50%', transform: 'translateY(-50%)',
                      background: 'none', border: 'none', cursor: 'pointer', color: '#667085', padding: 6,
                    }}
                  >
                    {showPwd ? <EyeOff size={18} /> : <Eye size={18} />}
                  </button>
                </div>
              </div>
              <div>
                <label htmlFor="reset-password-confirm" style={labelStyle}>Confirmar senha nova</label>
                <input
                  id="reset-password-confirm"
                  type={showPwd ? 'text' : 'password'}
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  style={inputStyle}
                  placeholder="Repita a senha nova"
                />
              </div>
              <button
                type="submit"
                disabled={busy}
                style={{
                  display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
                  background: '#FF7900', color: '#FFFFFF', fontWeight: 700, fontSize: 15,
                  padding: '13px 16px', borderRadius: 10, border: 'none',
                  cursor: busy ? 'wait' : 'pointer', opacity: busy ? 0.7 : 1,
                }}
              >
                <Lock size={16} /> {busy ? 'Redefinindo...' : 'Redefinir senha'}
              </button>
            </form>
          </>
        )}
      </div>
    </div>
  );
};
