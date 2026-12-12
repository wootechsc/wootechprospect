/**
 * Rótulos de provedores WhatsApp para o cliente final do WooTech Prospect.
 * Regra de produto: nunca expor nomes de motores (WAHA, Evolution, Baileys,
 * Z-API, UAZAPI) na UI do cliente — só "API não oficial" e "API do Meta".
 * O sufixo descritivo diferencia as opções de configuração sem citar o motor.
 * Nomes técnicos ficam restritos à área do Mega Admin (admin da plataforma).
 */

export const WHATSAPP_PROVIDER_FRIENDLY_LABELS: Record<string, string> = {
  baileys: 'API não oficial — QR Code direto',
  waha: 'API não oficial — servidor dedicado',
  evolution: 'API não oficial — servidor externo',
  zapi: 'API não oficial — nuvem',
  uazapi: 'API não oficial — por instância',
  meta: 'API do Meta',
};

/** Rótulo amigável completo; provedor desconhecido nunca ecoa o id técnico. */
export function friendlyWhatsAppProviderLabel(provider?: string | null): string {
  const key = provider?.trim().toLowerCase();
  if (key && key in WHATSAPP_PROVIDER_FRIENDLY_LABELS) {
    return WHATSAPP_PROVIDER_FRIENDLY_LABELS[key];
  }
  return 'API não oficial';
}

/** Tipo de conexão (filtro e rótulo do card): só os dois termos do cliente. */
export function friendlyWhatsAppProviderKind(
  provider?: string | null
): 'API não oficial' | 'API do Meta' {
  return provider?.trim().toLowerCase() === 'meta' ? 'API do Meta' : 'API não oficial';
}

/**
 * Sanitiza textos vindos do backend (erros, logs, descrições, disclaimers)
 * trocando nomes de motores e marcas antigas pelos termos do cliente final.
 */
export function sanitizeProviderTerms(text?: string | null): string {
  if (text == null) return '';
  let result = text;

  const replacements: [RegExp, string][] = [
    // API oficial primeiro, para não sobrar "(Cloud API)" duplicado
    [/\bAPI\s+oficial\s+da\s+Meta\s*\(\s*Cloud\s+API\s*\)/gi, 'API do Meta'],
    [/\bMeta\s+Cloud\s+API\b/gi, 'API do Meta'],
    [/\bWhatsApp\s+Cloud\s+API\b/gi, 'API do Meta'],
    [/\bCloud\s+API\b/gi, 'API do Meta'],
    [/\bAPI\s+oficial\s+da\s+Meta\b/gi, 'API do Meta'],
    // Motores não oficiais
    [/\bWAHA\s*\/\s*WPPConnect\b/gi, 'API não oficial'],
    [/\bWPPConnect\b/gi, 'API não oficial'],
    [/\bWAHA\b/gi, 'API não oficial'],
    [/\bEvolution\s+API\b/gi, 'API não oficial'],
    [/\bEvolution\b/gi, 'API não oficial'],
    [/\bBaileys\b/gi, 'API não oficial'],
    [/\bZ-API\b/gi, 'API não oficial'],
    [/\bUAZAPI\b/gi, 'API não oficial'],
    // Marcas antigas
    [/\bZapFlow\b/gi, 'WooTech Prospect'],
    [/\bWootech\s+CRM\b/gi, 'WooTech Prospect'],
    // Fluidez gramatical após a troca
    [/\bservidor\s+API\s+não\s+oficial\b/gi, 'servidor da API não oficial'],
    [/\bservidores\s+API\s+não\s+oficial\b/gi, 'servidores da API não oficial'],
  ];

  for (const [pattern, replacement] of replacements) {
    result = result.replace(pattern, replacement);
  }
  return result;
}
