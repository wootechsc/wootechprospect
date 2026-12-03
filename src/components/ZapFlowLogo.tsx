import React from 'react';
import { WootechLogo } from './WootechLogo';

/**
 * Compatibility wrapper preserving existing imports while rendering the official Wootech CRM mark.
 */
export function ZapFlowLogo({
  size = 38,
  onClick,
  title = 'Wootech CRM',
  className = '',
  hero = false,
}: {
  size?: number;
  onClick?: () => void;
  title?: string;
  className?: string;
  hero?: boolean;
}) {
  return (
    <WootechLogo
      variant={hero ? 'stacked' : 'icon'}
      size={size}
      onClick={onClick}
      title={title}
      className={className}
    />
  );
}
