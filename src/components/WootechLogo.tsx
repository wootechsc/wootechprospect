import React, { useId } from 'react';

export interface WootechLogoProps {
  /** 'stacked' matches the sidebar lockup; 'horizontal' for compact bars; 'icon' for mini-rail / favicon */
  variant?: 'stacked' | 'horizontal' | 'icon';
  /** 'auto' adapts to light/dark CSS theme; 'dark' forces light text for dark surfaces; 'light' forces dark text */
  surface?: 'auto' | 'dark' | 'light';
  /** Icon height in pixels (used for icon mode or scaling) */
  size?: number;
  /** Subtitle below WOOTECH (default: 'PROSPECT' — nunca 'CRM EMPRESARIAL') */
  subtitle?: string;
  onClick?: () => void;
  title?: string;
  className?: string;
}

/**
 * Official WooTech Prospect brand mark.
 * Preserves the pixelated orange-gradient W symbol, WOOTECH wordmark, and PROSPECT signature.
 */
export function WootechMark({ size = 38, className = '' }: { size?: number; className?: string }) {
  const uid = useId().replace(/:/g, '');
  const gradId = `wt-grad-${uid}`;
  const gradAltId = `wt-grad-alt-${uid}`;
  const width = Math.round(size * 1.48);

  return (
    <svg
      width={width}
      height={size}
      viewBox="0 0 74 50"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={gradId} x1="4" y1="6" x2="62" y2="46" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFA229" />
          <stop offset="48%" stopColor="#FF7900" />
          <stop offset="100%" stopColor="#E65300" />
        </linearGradient>
        <linearGradient id={gradAltId} x1="26" y1="16" x2="54" y2="44" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFB347" />
          <stop offset="100%" stopColor="#FF7900" />
        </linearGradient>
      </defs>

      {/* Main bold geometric W */}
      <path
        d="M5 10H16.5L23.5 31.5L31.5 14H40.5L48.5 31.5L55.5 10H64L53.2 42H43.5L36 25.5L28.5 42H18.8L5 10Z"
        fill={`url(#${gradId})`}
      />
      {/* Subtle faceted highlight on center peak */}
      <path
        d="M31.5 14H40.5L36 25.5L31.5 14Z"
        fill={`url(#${gradAltId})`}
        opacity="0.88"
      />
      {/* Signature pixelated squares dispersing at top-right of the W */}
      <rect x="57" y="4" width="5.2" height="5.2" rx="0.8" fill="#FFA229" />
      <rect x="64" y="2" width="4.4" height="4.4" rx="0.7" fill="#FF7900" />
      <rect x="64.5" y="8.2" width="4.6" height="4.6" rx="0.7" fill="#FF8C1A" />
      <rect x="70.2" y="5.2" width="3.2" height="3.2" rx="0.6" fill="#FFB347" />
      <rect x="51.2" y="6.2" width="4.2" height="4.2" rx="0.6" fill="#FF7900" opacity="0.92" />
    </svg>
  );
}

export function WootechLogo({
  variant = 'stacked',
  surface = 'auto',
  size = 36,
  subtitle = 'PROSPECT',
  onClick,
  title = 'WooTech Prospect',
  className = '',
}: WootechLogoProps) {
  const wooColor =
    surface === 'dark' ? '#FFFFFF' : surface === 'light' ? '#171717' : 'var(--tinta-1, #171717)';
  const subColor =
    surface === 'dark' ? '#9CA3AF' : surface === 'light' ? '#667085' : 'var(--tinta-2, #667085)';

  if (variant === 'icon') {
    return (
      <div
        className={`wt-logo wt-logo-icon ${className}`}
        role={onClick ? 'button' : undefined}
        tabIndex={onClick ? 0 : undefined}
        title={title}
        onClick={onClick}
        onKeyDown={(e) => e.key === 'Enter' && onClick?.()}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          cursor: onClick ? 'pointer' : 'default',
          flexShrink: 0,
        }}
      >
        <WootechMark size={Math.max(22, Math.round(size * 0.72))} />
      </div>
    );
  }

  if (variant === 'horizontal') {
    return (
      <div
        className={`wt-logo wt-logo-horizontal ${className}`}
        role={onClick ? 'button' : undefined}
        tabIndex={onClick ? 0 : undefined}
        title={title}
        onClick={onClick}
        onKeyDown={(e) => e.key === 'Enter' && onClick?.()}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 10,
          cursor: onClick ? 'pointer' : 'default',
          flexShrink: 0,
        }}
      >
        <WootechMark size={Math.round(size * 0.85)} />
        <div style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.05 }}>
          <span
            style={{
              fontFamily: "var(--fonte-titulo, 'Inter', system-ui, sans-serif)",
              fontWeight: 800,
              fontSize: Math.round(size * 0.48),
              letterSpacing: '0.03em',
              display: 'inline-flex',
              alignItems: 'baseline',
            }}
          >
            <span style={{ color: wooColor }}>WOO</span>
            <span style={{ color: '#FF7900' }}>TECH</span>
          </span>
          {subtitle && (
            <span
              style={{
                fontFamily: "var(--fonte-texto, 'Inter', system-ui, sans-serif)",
                fontWeight: 600,
                fontSize: Math.max(8.5, Math.round(size * 0.24)),
                letterSpacing: '0.2em',
                color: subColor,
                marginTop: 2,
                textTransform: 'uppercase',
              }}
            >
              {subtitle}
            </span>
          )}
        </div>
      </div>
    );
  }

  // Stacked (Sidebar lockup matching the Light & Dark mockups)
  return (
    <div
      className={`wt-logo wt-logo-stacked ${className}`}
      role={onClick ? 'button' : undefined}
      tabIndex={onClick ? 0 : undefined}
      title={title}
      onClick={onClick}
      onKeyDown={(e) => e.key === 'Enter' && onClick?.()}
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        textAlign: 'center',
        gap: 4,
        cursor: onClick ? 'pointer' : 'default',
        userSelect: 'none',
      }}
    >
      <WootechMark size={size} />
      <div
        style={{
          fontFamily: "var(--fonte-titulo, 'Inter', system-ui, sans-serif)",
          fontWeight: 800,
          fontSize: Math.round(size * 0.56),
          letterSpacing: '0.04em',
          lineHeight: 1.05,
        }}
      >
        <span style={{ color: wooColor }}>WOO</span>
        <span style={{ color: '#FF7900' }}>TECH</span>
      </div>
      {subtitle && (
        <div
          style={{
            fontFamily: "var(--fonte-texto, 'Inter', system-ui, sans-serif)",
            fontWeight: 600,
            fontSize: Math.max(9, Math.round(size * 0.25)),
            letterSpacing: '0.22em',
            color: subColor,
            textTransform: 'uppercase',
            lineHeight: 1.2,
          }}
        >
          {subtitle}
        </div>
      )}
    </div>
  );
}
