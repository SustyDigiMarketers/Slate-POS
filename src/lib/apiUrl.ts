/**
 * SLATE POS — Environment-Aware API URL Resolver
 * Ensures web builds continue calling same-origin /api/* routes while Tauri 2 desktop
 * bundles invoke the configured HTTPS production API backend explicitly.
 */

function getEnvValue(key: string): string | undefined {
  try {
    if (typeof import.meta !== 'undefined' && (import.meta as any).env?.[key]) {
      return String((import.meta as any).env[key]).trim();
    }
  } catch {
    // ignore
  }
  if (typeof process !== 'undefined' && process.env?.[key]) {
    return String(process.env[key]).trim();
  }
  return undefined;
}

export function isTauriEnvironment(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean(
    (window as any).__TAURI_INTERNALS__ ||
      (window as any).__TAURI__ ||
      window.location?.protocol === 'tauri:' ||
      window.location?.hostname === 'tauri.localhost'
  );
}

export function getClientRequestSource(): 'DESKTOP_TAURI' | 'DESKTOP_ELECTRON' | 'WEB' {
  if (isTauriEnvironment()) return 'DESKTOP_TAURI';
  if (typeof window !== 'undefined' && ((window as any).electronAPI || (window as any).electron)) {
    return 'DESKTOP_ELECTRON';
  }
  return 'WEB';
}

export function sanitizeApiBaseUrl(rawUrl: string | undefined): string | undefined {
  if (!rawUrl) return undefined;
  const trimmed = rawUrl.trim();
  if (!trimmed) return undefined;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return undefined;
  }

  const host = parsed.hostname.toLowerCase();
  const isLoopback = host === 'localhost' || host === '127.0.0.1';
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopback)) {
    return undefined;
  }
  if (parsed.username || parsed.password) {
    return undefined;
  }

  return parsed.origin;
}

export function resolveApiUrl(path: string): string {
  const cleanPath = path.startsWith('/') ? path : `/${path}`;

  if (typeof window === 'undefined' || !isTauriEnvironment()) {
    return cleanPath;
  }

  const configuredBase =
    sanitizeApiBaseUrl(getEnvValue('VITE_API_BASE_URL')) ||
    sanitizeApiBaseUrl(getEnvValue('VITE_APP_URL'));

  if (!configuredBase) {
    return cleanPath;
  }

  return `${configuredBase}${cleanPath}`;
}
