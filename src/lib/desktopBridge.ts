/**
 * SLATE POS — Desktop Runtime Bridge & IPC Integration
 *
 * Supports:
 * 1. Tauri 2 Windows Desktop runtime (`window.__TAURI_INTERNALS__` + `@tauri-apps/api/window` + deep links)
 * 2. Electron desktop preload runtime (`window.electronAPI || window.electron`)
 *
 * Returns false in standard web browsers so desktop-only window controls
 * remain hidden on web.
 */

import { isTauriEnvironment } from './apiUrl';

export interface ElectronWindowAPI {
  minimize?: () => void;
  maximize?: () => void;
  unmaximize?: () => void;
  close?: () => void;
  isMaximized?: () => boolean;
  isDesktop?: boolean;
}

declare global {
  interface Window {
    electronAPI?: ElectronWindowAPI;
    electron?: ElectronWindowAPI;
    __TAURI_INTERNALS__?: any;
  }
}

export function isDesktopRuntime(): boolean {
  if (typeof window === 'undefined') return false;

  if (isTauriEnvironment()) {
    return true;
  }

  const api = window.electronAPI || window.electron;
  if (!api) return false;

  const hasClose = typeof api.close === 'function';
  const hasMinimize = typeof api.minimize === 'function';
  const hasMaximize = typeof api.maximize === 'function';

  return Boolean(hasClose && hasMinimize && hasMaximize);
}

export async function minimizeWindow(): Promise<void> {
  if (isTauriEnvironment()) {
    try {
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      await getCurrentWindow().minimize();
      return;
    } catch {
      // ignore if window plugin unavailable
    }
  }

  const api = window.electronAPI || window.electron;
  if (api && typeof api.minimize === 'function') {
    api.minimize();
  }
}

export async function toggleMaximizeWindow(): Promise<boolean> {
  if (isTauriEnvironment()) {
    try {
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      const win = getCurrentWindow();
      const currentlyMax = await win.isMaximized();
      if (currentlyMax) {
        await win.unmaximize();
        return false;
      }
      await win.maximize();
      return true;
    } catch {
      return false;
    }
  }

  const api = window.electronAPI || window.electron;
  if (api && typeof api.maximize === 'function') {
    if (typeof api.isMaximized === 'function' && api.isMaximized()) {
      if (typeof api.unmaximize === 'function') {
        api.unmaximize();
        return false;
      }
    }
    api.maximize();
    return true;
  }
  return false;
}

export async function closeWindow(): Promise<void> {
  if (isTauriEnvironment()) {
    try {
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      await getCurrentWindow().close();
      return;
    } catch {
      // ignore if window plugin unavailable
    }
  }

  const api = window.electronAPI || window.electron;
  if (api && typeof api.close === 'function') {
    api.close();
  }
}

/**
 * Registers Tauri 2 deep-link callback listener (e.g. `slatepos://auth/callback#...`)
 * so Windows password recovery links open directly into the desktop app.
 */
export async function subscribeToDesktopDeepLinks(
  onDeepLinkUrl: (url: string) => void
): Promise<() => void> {
  if (!isTauriEnvironment()) {
    return () => {};
  }

  try {
    const { getCurrent, onOpenUrl } = await import('@tauri-apps/plugin-deep-link');
    const initialUrls = await getCurrent().catch(() => null);
    if (Array.isArray(initialUrls)) {
      for (const u of initialUrls) {
        if (typeof u === 'string' && u.startsWith('slatepos://')) {
          onDeepLinkUrl(u);
        }
      }
    }

    const unlisten = await onOpenUrl((urls) => {
      if (Array.isArray(urls)) {
        for (const u of urls) {
          if (typeof u === 'string' && u.startsWith('slatepos://')) {
            onDeepLinkUrl(u);
          }
        }
      }
    });

    return () => {
      try {
        unlisten();
      } catch {
        // ignore cleanup error
      }
    };
  } catch {
    return () => {};
  }
}
