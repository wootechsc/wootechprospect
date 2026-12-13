// Base da API quando o front roda fora do monolito (Cloudflare Pages).
// Sem VITE_API_URL, nada muda: chamadas /api relativas na mesma origem (rollback).
// Com VITE_API_URL, reescreve /api/* para a API e forca credentials:'include'
// (cookie de sessao HttpOnly SameSite=Lax no subdominio da API).
// Gerado via FreeLLM e revisado (pathname exato, Request/body, hrefs de download).

declare global {
  interface ImportMetaEnv {
    VITE_API_URL?: string;
  }
  interface Window {
    __wooprospectApiBaseInstalled?: boolean;
  }
}

export const API_BASE = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '');

function apiUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw, window.location.origin);
  } catch {
    return null;
  }
  if (url.origin !== window.location.origin) return null;
  if (url.pathname !== '/api' && !url.pathname.startsWith('/api/')) return null;
  return API_BASE + url.pathname + url.search + url.hash;
}

if (API_BASE && !window.__wooprospectApiBaseInstalled) {
  window.__wooprospectApiBaseInstalled = true;

  const originalFetch = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const raw =
      typeof input === 'string' ? input : input instanceof Request ? input.url : input.toString();
    const target = apiUrl(raw);
    if (!target) return originalFetch(input, init);
    if (input instanceof Request && !init) {
      // Preserva method/headers/body/signal do Request original.
      return originalFetch(new Request(target, input), { credentials: 'include' });
    }
    return originalFetch(target, { ...init, credentials: 'include' });
  };

  // Hrefs diretos para a API (export CSV, OpenAPI): cookie Lax acompanha
  // navegacao top-level GET para o subdominio da API.
  document.addEventListener(
    'click',
    (event) => {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey)
        return;
      const anchor = (event.target as HTMLElement | null)?.closest?.('a');
      if (!anchor?.href) return;
      const target = apiUrl(anchor.href);
      if (target) anchor.href = target;
    },
    true,
  );
}
