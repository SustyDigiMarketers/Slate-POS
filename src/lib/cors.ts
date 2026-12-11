/**
 * SLATE POS — Secure CORS Policy Enforcement
 * Restricts cross-origin API access strictly to authorized local, preview, and production domains.
 * Rejects arbitrary third-party *.vercel.app origins.
 */

export function isAllowedCorsOrigin(origin: string | undefined): boolean {
  if (!origin) return false;

  try {
    const parsed = new URL(origin);
    const host = parsed.hostname.toLowerCase();
    const port = parsed.port;

    // 1. Localhost and development loopbacks
    if (host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0') {
      return true;
    }

    // 1b. Tauri 2 Desktop WebView origins (exact protocol/host match only)
    if (
      origin === 'tauri://localhost' ||
      origin === 'http://tauri.localhost' ||
      origin === 'https://tauri.localhost' ||
      (parsed.protocol === 'tauri:' && host === 'localhost')
    ) {
      return true;
    }

    // 2. Google Cloud Run / AI Studio container previews
    if (host.endsWith('.run.app') && (host.startsWith('ais-dev-') || host.startsWith('ais-pre-'))) {
      return true;
    }

    // 3. Explicitly configured production / preview app URLs
    const configuredAppUrl = process.env.APP_URL || process.env.VITE_APP_URL;
    if (configuredAppUrl) {
      try {
        const configuredHost = new URL(configuredAppUrl).hostname.toLowerCase();
        if (host === configuredHost || host.endsWith('.' + configuredHost)) {
          return true;
        }
      } catch {}
    }

    const vercelProdUrl = process.env.VERCEL_PROJECT_PRODUCTION_URL;
    if (vercelProdUrl && host === vercelProdUrl.toLowerCase()) {
      return true;
    }

    const vercelDeploymentUrl = process.env.VERCEL_URL;
    if (vercelDeploymentUrl && host === vercelDeploymentUrl.toLowerCase()) {
      return true;
    }

    // 4. Exact SLATE POS project domains on Vercel (e.g., slate-pos.vercel.app, slate-pos-preview.vercel.app)
    // Disallows arbitrary third-party attacker domains on *.vercel.app
    const isSlateVercel = /^([a-z0-9_-]+--)?slate-pos(-[a-z0-9_-]+)?\.vercel\.app$/i.test(host);
    if (isSlateVercel) {
      return true;
    }

    return false;
  } catch {
    return false;
  }
}

/**
 * Applies standard secure CORS headers if origin is permitted
 */
export function applyCorsHeaders(req: any, res: any, methods: string = 'GET,POST,OPTIONS'): boolean {
  const origin = (req.headers?.['origin'] || req.headers?.['Origin']) as string | undefined;

  if (origin && isAllowedCorsOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Methods', methods);
    res.setHeader(
      'Access-Control-Allow-Headers',
      'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version, Authorization'
    );
    res.setHeader('Vary', 'Origin');
    return true;
  }

  return false;
}
