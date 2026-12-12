import React, { useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Building2,
  Check,
  CreditCard,
  Eye,
  EyeOff,
  Lock,
  MessageSquare,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { WootechLogo } from './WootechLogo';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: string;
  platform_role?: 'mega_admin' | 'reseller_admin' | 'user';
  reseller_id?: string | null;
}

interface AuthGateProps {
  initialized: boolean;
  onAuthenticated: (user: AuthUser, opts?: { firstSetup?: boolean }) => void;
  /** Modo visualização (?preview=instalacao): não envia nada ao servidor. */
  preview?: boolean;
}

function getPasswordStrength(pwd: string): { score: number; label: string; tone: 'weak' | 'mid' | 'strong' } {
  if (!pwd) return { score: 0, label: '', tone: 'weak' };
  let score = 0;
  if (pwd.length >= 8) score += 1;
  if (pwd.length >= 12) score += 1;
  if (/[A-Za-zÀ-ÿ]/.test(pwd) && /\d/.test(pwd)) score += 1;
  if (/[^A-Za-zÀ-ÿ0-9]/.test(pwd)) score += 1;
  if (score <= 1) return { score: 1, label: 'Fraca', tone: 'weak' };
  if (score <= 2) return { score: 2, label: 'Boa', tone: 'mid' };
  return { score: 3, label: 'Forte', tone: 'strong' };
}

export const AuthGate: React.FC<AuthGateProps> = ({ initialized, onAuthenticated, preview = false }) => {
  const [step, setStep] = useState<1 | 2>(1);
  const [previewDone, setPreviewDone] = useState(false);
  const [aceitouTermos, setAceitouTermos] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState(() => localStorage.getItem('wootech-remember-email') || '');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [rememberAccess, setRememberAccess] = useState(() => Boolean(localStorage.getItem('wootech-remember-email')));
  const [showRecoveryInfo, setShowRecoveryInfo] = useState(false);
  const [showPwd, setShowPwd] = useState(false);

  // Step 2: Company Profile
  const [companyName, setCompanyName] = useState('');
  const [segment, setSegment] = useState('');
  const [whatWeDo, setWhatWeDo] = useState('');
  const [whoWeServe, setWhoWeServe] = useState('');
  const [toneOfVoice, setToneOfVoice] = useState('');
  const [blacklist, setBlacklist] = useState('');
  const [forbiddenJargon, setForbiddenJargon] = useState('');

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const strength = getPasswordStrength(password);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      if (rememberAccess) {
        localStorage.setItem('wootech-remember-email', email.trim());
      } else {
        localStorage.removeItem('wootech-remember-email');
      }
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || `Erro HTTP ${res.status}`);
      onAuthenticated(json.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao entrar.');
    } finally {
      setBusy(false);
    }
  };

  const handleNextStep = (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (name.trim().length < 2) return setError('Informe seu nome completo.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return setError('Informe um e-mail válido.');
    if (password.length < 8 || !/[A-Za-zÀ-ÿ]/.test(password) || !/\d/.test(password)) {
      return setError('A senha precisa ter pelo menos 8 caracteres, com letras e números.');
    }
    if (password !== confirmPassword) return setError('As senhas não coincidem.');
    setStep(2);
  };

  const handleCompleteSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (preview) {
      setPreviewDone(true);
      return;
    }
    setBusy(true);
    try {
      const res = await fetch('/api/auth/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          email: email.trim(),
          password,
          companyProfile: {
            companyName: companyName.trim(),
            segment: segment.trim(),
            whatWeDo: whatWeDo.trim(),
            whoWeServe: whoWeServe.trim(),
            toneOfVoice: toneOfVoice.trim(),
            blacklist,
            forbiddenJargon,
          },
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || `Erro HTTP ${res.status}`);
      onAuthenticated(json.user, { firstSetup: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao criar conta.');
    } finally {
      setBusy(false);
    }
  };

  if (!initialized) {
    const railSteps = [
      { id: 'conta', label: 'Conta admin', sub: 'Acesso protegido da operação', icon: <Lock size={15} />, state: step === 1 ? 'active' : 'done' },
      { id: 'empresa', label: 'Perfil da empresa', sub: 'Ficha que guia os agentes', icon: <Building2 size={15} />, state: step === 2 ? 'active' : '' },
      { id: 'whatsapp', label: 'WhatsApp', sub: 'API não oficial ou API do Meta', icon: <MessageSquare size={15} />, state: '' },
      { id: 'ia', label: 'IA (BYOK)', sub: 'Provedor e modelo', icon: <Sparkles size={15} />, state: '' },
      { id: 'pix', label: 'Checkout / Pix', sub: 'Recebimento direto', icon: <CreditCard size={15} />, state: '' },
    ];
    return (
      <div className="onb-overlay is-setup" role="main" aria-label="Instalação do WooTech Prospect">
        <div className="onb-shell">
          <aside className="onb-rail">
            <div className="onb-rail-top">
              <WootechLogo variant="horizontal" size={32} subtitle="PROSPECT" />
              <p className="onb-rail-desc">
                Primeiro a conta administradora e o perfil da empresa. Depois WhatsApp, IA e Pix, cada um ajustável em Configurações.
              </p>
            </div>
            <ol className="onb-rail-steps" aria-label="Etapas">
              {railSteps.map((r) => (
                <li key={r.id}>
                  <div aria-current={r.state === 'active' ? 'step' : undefined} className={`onb-rail-step ${r.state}`}>
                    <span className="onb-step-ico">{r.state === 'done' ? <Check size={14} /> : r.icon}</span>
                    <span className="onb-step-txt">
                      <strong>{r.label}</strong>
                      <small>{r.sub}</small>
                    </span>
                  </div>
                </li>
              ))}
            </ol>
            <span className="auth-sec-pill onb-sec-pill" title="Sessão HttpOnly, hash scrypt, proteção CSRF e anti-força-bruta">
              <ShieldCheck size={13} /> Sessão HttpOnly · scrypt · CSRF · anti-força-bruta
            </span>
          </aside>
          <main className="onb-main">
            <section className="onb-stage">
              {preview && (
                <div className="onb-preview-note" role="status">
                  <strong>Modo visualização.</strong>{' '}
                  {previewDone
                    ? 'Tudo certo: numa instalação nova, aqui a conta seria criada e o onboarding seguiria para o WhatsApp. Nada foi salvo.'
                    : 'É assim que a instalação aparece para quem abre o WooTech Prospect pela primeira vez. Nada do que você digitar aqui é salvo.'}{' '}
                  <a href="/">Voltar ao painel</a>
                </div>
              )}
              <p className="onb-kicker mono">{step === 1 ? 'PASSO 1 DE 5 · CONTA ADMIN' : 'PASSO 2 DE 5 · PERFIL DA EMPRESA'}</p>
              <div className="onb-card auth-in-onb">
                {step === 1 ? (
                  <form className="auth-form" onSubmit={handleNextStep}>
                    <div className="auth-head">
                      <h1>Proteja sua instalação</h1>
                      <p>Crie a conta administradora do WooTech Prospect. Depois desta etapa, o cadastro público fica bloqueado permanentemente.</p>
                    </div>

                    {error && <div className="auth-error" role="alert">{error}</div>}

                    <label className="auth-field">
                      <span>Seu nome</span>
                      <input
                        className="input"
                        placeholder="Ex.: Paulo Silva"
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        required
                        autoFocus
                      />
                    </label>

                    <label className="auth-field">
                      <span>E-mail de acesso</span>
                      <input
                        className="input"
                        type="email"
                        autoComplete="username"
                        placeholder="voce@suaempresa.com"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        required
                      />
                    </label>

                    <label className="auth-field">
                      <span>Senha forte (mín. 8 caracteres, letra e número)</span>
                      <div className="auth-pwd-wrap">
                        <input
                          className="input"
                          type={showPwd ? 'text' : 'password'}
                          autoComplete="new-password"
                          placeholder="Crie uma senha forte"
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          required
                        />
                        <button
                          type="button"
                          className="auth-pwd-eye"
                          onClick={() => setShowPwd((v) => !v)}
                          aria-label={showPwd ? 'Ocultar senha' : 'Mostrar senha'}
                        >
                          {showPwd ? <EyeOff size={15} /> : <Eye size={15} />}
                        </button>
                      </div>
                      {password && (
                        <div className={`auth-strength is-${strength.tone}`}>
                          <div className="auth-strength-bars">
                            <i className={strength.score >= 1 ? 'on' : ''} />
                            <i className={strength.score >= 2 ? 'on' : ''} />
                            <i className={strength.score >= 3 ? 'on' : ''} />
                          </div>
                          <span>Força: {strength.label}</span>
                        </div>
                      )}
                    </label>

                    <label className="auth-field">
                      <span>Confirmar senha</span>
                      <input
                        className="input"
                        type={showPwd ? 'text' : 'password'}
                        autoComplete="new-password"
                        placeholder="Repita a senha"
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                        required
                      />
                    </label>

                    <button type="submit" className="btn btn-acao auth-submit">
                      Continuar para Ficha da Empresa <ArrowRight size={15} />
                    </button>
                  </form>
                ) : (
                  <form className="auth-form" onSubmit={handleCompleteSetup}>
                    <div className="auth-head">
                      <h1>Conte sobre sua empresa</h1>
                      <p>O nome vai direto para sua operação e todas as regras guiam os agentes no WhatsApp. Você pode editar depois.</p>
                    </div>

                    {error && <div className="auth-error" role="alert">{error}</div>}

                    <div className="auth-grid-2">
                      <label className="auth-field">
                        <span>Nome da empresa</span>
                        <input
                          className="input"
                          placeholder="Ex.: Clínica Prime, Studio Aurora…"
                          value={companyName}
                          onChange={(e) => setCompanyName(e.target.value)}
                          autoFocus
                        />
                      </label>
                      <label className="auth-field">
                        <span>Segmento / Nicho</span>
                        <input
                          className="input"
                          placeholder="Ex.: Saúde, E-commerce, Advocacia…"
                          value={segment}
                          onChange={(e) => setSegment(e.target.value)}
                        />
                      </label>
                    </div>

                    <label className="auth-field">
                      <span>O que a empresa faz</span>
                      <textarea
                        className="textarea"
                        rows={2}
                        placeholder="Resumo do que você vende ou entrega…"
                        value={whatWeDo}
                        onChange={(e) => setWhatWeDo(e.target.value)}
                      />
                    </label>

                    <div className="auth-grid-2">
                      <label className="auth-field">
                        <span>Para quem resolve (ICP)</span>
                        <input
                          className="input"
                          placeholder="Quem é o cliente ideal e qual dor resolve"
                          value={whoWeServe}
                          onChange={(e) => setWhoWeServe(e.target.value)}
                        />
                      </label>
                      <label className="auth-field">
                        <span>Tom de voz</span>
                        <input
                          className="input"
                          placeholder="Ex.: Consultivo, direto e humano"
                          value={toneOfVoice}
                          onChange={(e) => setToneOfVoice(e.target.value)}
                        />
                      </label>
                    </div>

                    <div className="auth-grid-2">
                      <label className="auth-field">
                        <span>Lista negra (separado por vírgula)</span>
                        <input
                          className="input"
                          placeholder="Ex.: política, desconto sem aprovação"
                          value={blacklist}
                          onChange={(e) => setBlacklist(e.target.value)}
                        />
                      </label>
                      <label className="auth-field">
                        <span>Jargões que não gosta de usar</span>
                        <input
                          className="input"
                          placeholder="Ex.: oi sumiu, querido, promoção relâmpago"
                          value={forbiddenJargon}
                          onChange={(e) => setForbiddenJargon(e.target.value)}
                        />
                      </label>
                    </div>

                    <label className="auth-terms">
                      <input type="checkbox" checked={aceitouTermos} onChange={(e) => setAceitouTermos(e.target.checked)} required />
                      <span>
                        Li e aceito os{' '}
                        <a href="/termos-de-uso.html" target="_blank" rel="noreferrer">
                          Termos de Uso
                        </a>
                        . Sei que conexões via API não oficial dependem das políticas do WhatsApp e sou responsável pelos dados dos meus clientes (LGPD).
                      </span>
                    </label>

                    <div className="auth-actions-row">
                      <button type="button" className="btn" onClick={() => setStep(1)} disabled={busy}>
                        <ArrowLeft size={14} /> Voltar
                      </button>
                      <button type="submit" className="btn btn-acao auth-submit" disabled={busy}>
                        <Check size={15} /> {busy ? 'Criando operação…' : 'Criar conta e entrar'}
                      </button>
                    </div>
                  </form>
                )}
              </div>
            </section>
          </main>
        </div>
      </div>
    );
  }

  // Split-Screen Exclusive WooTech Prospect Login
  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'grid',
        gridTemplateColumns: 'minmax(0, 1.05fr) minmax(0, 1fr)',
        background: '#ffffff',
        fontFamily: "var(--fonte-texto, 'Inter', system-ui, sans-serif)",
      }}
      className="wt-login-split"
    >
      {/* Lado Esquerdo: Fundo Grafite + Logo Oficial WooTech Prospect + Identidade Laranja */}
      <section
        style={{
          position: 'relative',
          background: 'radial-gradient(circle at 18% 15%, rgba(255, 121, 0, 0.22) 0%, transparent 45%), radial-gradient(circle at 85% 88%, rgba(255, 121, 0, 0.16) 0%, transparent 42%), #0E1015',
          color: '#FFFFFF',
          padding: '48px 56px',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          overflow: 'hidden',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <WootechLogo variant="horizontal" surface="dark" size={38} subtitle="PROSPECT" />
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              fontSize: 11.5,
              fontWeight: 600,
              padding: '5px 11px',
              borderRadius: 999,
              background: 'rgba(255, 121, 0, 0.14)',
              border: '1px solid rgba(255, 121, 0, 0.35)',
              color: '#FFA24D',
            }}
          >
            <ShieldCheck size={13} /> Ambiente Seguro
          </span>
        </div>

        <div style={{ maxWidth: 460, margin: '48px 0' }}>
          <div
            style={{
              display: 'inline-block',
              fontSize: 11,
              fontWeight: 700,
              letterSpacing: '0.14em',
              textTransform: 'uppercase',
              color: '#FF7900',
              marginBottom: 14,
            }}
          >
            PLATAFORMA COMERCIAL MULTICANAL
          </div>
          <h2
            style={{
              fontSize: 34,
              fontWeight: 800,
              lineHeight: 1.15,
              letterSpacing: '-0.03em',
              marginBottom: 16,
              color: '#FFFFFF',
            }}
          >
            Centralize vendas, WhatsApp e inteligência artificial em uma única plataforma.
          </h2>
          <p style={{ fontSize: 15, lineHeight: 1.6, color: '#9CA3AF', marginBottom: 28 }}>
            Gerencie suas instâncias de WhatsApp (API não oficial e API do Meta) com funil comercial, propostas A4, financeiro e agentes autônomos.
          </p>

          <div style={{ display: 'grid', gap: 12 }}>
            {[
              'Múltiplas conexões de WhatsApp simultâneas com isolamento entre empresas',
              'Central de conversas, funil comercial, propostas e agenda integrados',
              'Sessão HttpOnly, criptografia AES-256-GCM e proteção CSRF nativa',
            ].map((item) => (
              <div key={item} style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13.5, color: '#E5E7EB' }}>
                <span
                  style={{
                    width: 20,
                    height: 20,
                    borderRadius: 999,
                    background: 'rgba(255, 121, 0, 0.18)',
                    border: '1px solid rgba(255, 121, 0, 0.45)',
                    color: '#FF7900',
                    display: 'grid',
                    placeItems: 'center',
                    flexShrink: 0,
                  }}
                >
                  <Check size={12} />
                </span>
                <span>{item}</span>
              </div>
            ))}
          </div>
        </div>

        <div style={{ fontSize: 12, color: '#6B7280', display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <span>© {new Date().getFullYear()} WooTech Prospect</span>
          <span>Segurança corporativa · LGPD</span>
        </div>
      </section>

      {/* Lado Direito: Fundo Branco + Formulário de Acesso */}
      <section
        style={{
          background: '#FFFFFF',
          color: '#171717',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '40px 32px',
        }}
      >
        <div style={{ width: '100%', maxWidth: 400 }}>
          <div style={{ marginBottom: 28 }}>
            <h1 style={{ fontSize: 26, fontWeight: 800, letterSpacing: '-0.025em', color: '#171717', marginBottom: 6 }}>
              Entrar no WooTech Prospect
            </h1>
            <p style={{ fontSize: 14, color: '#667085' }}>
              Informe suas credenciais para acessar o painel da sua empresa.
            </p>
          </div>

          <form onSubmit={handleLogin} style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {error && (
              <div
                role="alert"
                style={{
                  padding: '11px 14px',
                  borderRadius: 10,
                  background: '#FEF2F2',
                  border: '1px solid #FECACA',
                  color: '#DC2626',
                  fontSize: 13,
                  fontWeight: 500,
                }}
              >
                {error}
              </div>
            )}

            <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span style={{ fontSize: 13, fontWeight: 600, color: '#374151' }}>E-mail</span>
              <input
                type="email"
                autoComplete="username"
                placeholder="voce@suaempresa.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                autoFocus
                style={{
                  height: 44,
                  padding: '0 14px',
                  borderRadius: 10,
                  border: '1px solid #D0D5DD',
                  background: '#FFFFFF',
                  color: '#171717',
                  fontSize: 14,
                  outline: 'none',
                }}
              />
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span style={{ fontSize: 13, fontWeight: 600, color: '#374151' }}>Senha</span>
              <div style={{ position: 'relative' }}>
                <input
                  type={showPwd ? 'text' : 'password'}
                  autoComplete="current-password"
                  placeholder="••••••••"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  style={{
                    width: '100%',
                    height: 44,
                    padding: '0 42px 0 14px',
                    borderRadius: 10,
                    border: '1px solid #D0D5DD',
                    background: '#FFFFFF',
                    color: '#171717',
                    fontSize: 14,
                    outline: 'none',
                  }}
                />
                <button
                  type="button"
                  onClick={() => setShowPwd((v) => !v)}
                  aria-label={showPwd ? 'Ocultar senha' : 'Mostrar senha'}
                  style={{
                    position: 'absolute',
                    right: 10,
                    top: '50%',
                    transform: 'translateY(-50%)',
                    border: 'none',
                    background: 'transparent',
                    color: '#667085',
                    cursor: 'pointer',
                    padding: 4,
                    display: 'grid',
                    placeItems: 'center',
                  }}
                >
                  {showPwd ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </label>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 13 }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, cursor: 'pointer', color: '#4B5563' }}>
                <input
                  type="checkbox"
                  checked={rememberAccess}
                  onChange={(e) => setRememberAccess(e.target.checked)}
                  style={{ accentColor: '#FF7900' }}
                />
                <span>Lembrar acesso</span>
              </label>

              <button
                type="button"
                onClick={() => setShowRecoveryInfo((v) => !v)}
                style={{
                  border: 'none',
                  background: 'transparent',
                  color: '#FF7900',
                  fontWeight: 600,
                  cursor: 'pointer',
                  fontSize: 13,
                }}
              >
                Recuperar senha
              </button>
            </div>

            {showRecoveryInfo && (
              <div
                style={{
                  padding: '12px 14px',
                  borderRadius: 10,
                  background: '#FFF2E5',
                  border: '1px solid rgba(255, 121, 0, 0.3)',
                  color: '#9A3412',
                  fontSize: 12.5,
                  lineHeight: 1.5,
                }}
              >
                Para redefinir a senha de administrador, solicite ao suporte da sua empresa ou execute{' '}
                <code style={{ fontFamily: 'monospace', fontWeight: 600 }}>npm run redefinir-senha</code> no servidor.
              </div>
            )}

            <button
              type="submit"
              disabled={busy}
              style={{
                height: 46,
                borderRadius: 10,
                border: '1px solid #FF7900',
                background: 'linear-gradient(135deg, #FF8A1F 0%, #FF7900 55%, #EA580C 100%)',
                color: '#FFFFFF',
                fontSize: 14.5,
                fontWeight: 700,
                cursor: busy ? 'not-allowed' : 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 8,
                boxShadow: '0 6px 18px -4px rgba(255, 121, 0, 0.5)',
                marginTop: 4,
              }}
            >
              <Lock size={15} /> {busy ? 'Verificando…' : 'Entrar'}
            </button>
          </form>

          <footer style={{ marginTop: 28, paddingTop: 16, borderTop: '1px solid #E5E7EB', fontSize: 11.5, color: '#98A2B3', textAlign: 'center' }}>
            Cookie HttpOnly · Senha scrypt · Proteção CSRF · Rate limit
          </footer>
        </div>
      </section>
    </div>
  );
};
