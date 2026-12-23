/**
 * SLATE POS — Genuine Multi-Page A4 Invoice Pagination & PDF / PNG Export Engine
 * Captures rendered A4 invoice pages with html2canvas-pro (Tailwind v4 oklch-safe)
 * and compiles real multi-page A4 portrait PDFs via jsPDF or stitched high-res PNGs.
 */

export interface InvoicePageSlice<T> {
  pageNumber: number;
  totalPages: number;
  items: T[];
  showTotalsAndFooter: boolean;
  isContinuation: boolean;
}

export interface InvoicePaginationOptions {
  firstPageWithFooterMax?: number;
  firstPageMax?: number;
  continuationPageMax?: number;
  lastPageWithFooterMax?: number;
}

/**
 * Deterministically splits invoice line items into A4 pages so:
 * - Page 1 with summary/footer never overflows or clips totals/payment info
 * - Long invoices paginate across multiple A4 sheets with Page X of Y numbering
 * - Final totals + Thank You + Payment Information + SLATE POS footer always fit cleanly
 */
export function paginateInvoiceItems<T>(
  items: T[],
  options?: InvoicePaginationOptions
): InvoicePageSlice<T>[] {
  const firstPageWithFooterMax = options?.firstPageWithFooterMax ?? 6;
  const firstPageMax = options?.firstPageMax ?? 12;
  const continuationPageMax = options?.continuationPageMax ?? 15;
  const lastPageWithFooterMax = options?.lastPageWithFooterMax ?? 9;

  const safeItems = Array.isArray(items) ? items : [];

  // Single-page fit
  if (safeItems.length <= firstPageWithFooterMax) {
    return [
      {
        pageNumber: 1,
        totalPages: 1,
        items: safeItems,
        showTotalsAndFooter: true,
        isContinuation: false,
      },
    ];
  }

  const rawPages: Array<{ items: T[]; showTotalsAndFooter: boolean; isContinuation: boolean }> = [];
  let cursor = 0;

  // Page 1: header + billing + items (summary moves to subsequent page)
  const firstSlice = safeItems.slice(cursor, cursor + firstPageMax);
  rawPages.push({
    items: firstSlice,
    showTotalsAndFooter: false,
    isContinuation: false,
  });
  cursor += firstSlice.length;

  // Middle continuation pages if remaining items exceed what fits with the footer
  while (safeItems.length - cursor > lastPageWithFooterMax) {
    const remaining = safeItems.length - cursor;
    // If remaining fits on one item-only continuation page, leave empty/overflow for summary page cleanly
    const takeCount = Math.min(continuationPageMax, remaining);
    const slice = safeItems.slice(cursor, cursor + takeCount);
    rawPages.push({
      items: slice,
      showTotalsAndFooter: false,
      isContinuation: true,
    });
    cursor += slice.length;
  }

  // Final page with remaining items (possibly 0 overflow items) + totals + Thank You + footer
  const tailSlice = safeItems.slice(cursor);
  rawPages.push({
    items: tailSlice,
    showTotalsAndFooter: true,
    isContinuation: true,
  });

  const totalPages = rawPages.length;
  return rawPages.map((p, idx) => ({
    pageNumber: idx + 1,
    totalPages,
    items: p.items,
    showTotalsAndFooter: p.showTotalsAndFooter,
    isContinuation: p.isContinuation,
  }));
}

const imageDataUrlCache = new Map<string, string>();

/**
 * Resolves an image URL (relative public asset or https storage URL) into a PNG/image Data URL
 * so canvas/PDF export never renders broken or cross-origin-tainted logos.
 */
export async function preloadImageAsDataUrl(
  url: string,
  fallbackUrl?: string
): Promise<string> {
  if (!url) return fallbackUrl || '';
  if (url.startsWith('data:image/')) return url;
  if (typeof window === 'undefined' || typeof fetch !== 'function') return url;

  const cached = imageDataUrlCache.get(url);
  if (cached) return cached;

  const tryFetchAsDataUrl = async (target: string): Promise<string | null> => {
    try {
      const response = await fetch(target, { mode: 'cors', credentials: 'same-origin' });
      if (!response.ok) return null;
      const blob = await response.blob();
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to encode image as data URL'));
        reader.readAsDataURL(blob);
      });
      return dataUrl.startsWith('data:image/') ? dataUrl : null;
    } catch {
      return null;
    }
  };

  const primary = await tryFetchAsDataUrl(url);
  if (primary) {
    imageDataUrlCache.set(url, primary);
    return primary;
  }

  if (fallbackUrl && fallbackUrl !== url) {
    const fallback = await tryFetchAsDataUrl(fallbackUrl);
    if (fallback) {
      imageDataUrlCache.set(url, fallback);
      return fallback;
    }
  }

  return url;
}

export function sanitizeInvoiceFilename(invoiceNumber: string, ext: 'pdf' | 'png'): string {
  const safe = (invoiceNumber || 'Invoice').replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
  return `${safe || 'SLATE_Invoice'}.${ext}`;
}

function triggerBrowserBlobDownload(blob: Blob, filename: string): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return;
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
}

/**
 * Waits until all <img> descendants inside page elements finish decoding before capture.
 */
async function waitForPageImages(pageElements: HTMLElement[]): Promise<void> {
  const imgs: HTMLImageElement[] = [];
  for (const el of pageElements) {
    imgs.push(...Array.from(el.querySelectorAll('img')));
  }
  await Promise.all(
    imgs.map((img) => {
      if (img.complete && img.naturalWidth > 0) return Promise.resolve();
      return new Promise<void>((resolve) => {
        const done = () => resolve();
        img.addEventListener('load', done, { once: true });
        img.addEventListener('error', done, { once: true });
        setTimeout(done, 1500);
      });
    })
  );
}

/**
 * Captures rendered A4 invoice page elements into a genuine multi-page A4 Portrait PDF and downloads it.
 */
export async function exportInvoicePagesToPdf(
  pageElements: HTMLElement[],
  filename: string
): Promise<{ success: boolean; byteLength: number; pageCount: number }> {
  if (!pageElements.length) {
    throw new Error('No invoice pages available for PDF export.');
  }

  await waitForPageImages(pageElements);

  const [{ jsPDF }, html2canvasMod] = await Promise.all([
    import('jspdf'),
    import('html2canvas-pro'),
  ]);
  const html2canvas = html2canvasMod.default;

  const pdf = new jsPDF({
    orientation: 'portrait',
    unit: 'pt',
    format: 'a4',
    compress: true,
  });

  const pageWidthPt = pdf.internal.pageSize.getWidth(); // 595.28pt
  const pageHeightPt = pdf.internal.pageSize.getHeight(); // 841.89pt

  for (let i = 0; i < pageElements.length; i++) {
    const el = pageElements[i];
    const canvas = await html2canvas(el, {
      scale: 2,
      useCORS: true,
      allowTaint: false,
      backgroundColor: '#FFFFFF',
      logging: false,
      windowWidth: el.scrollWidth || 794,
      windowHeight: el.scrollHeight || 1123,
    });

    const imgData = canvas.toDataURL('image/png', 1.0);
    if (i > 0) {
      pdf.addPage('a4', 'portrait');
    }
    pdf.addImage(imgData, 'PNG', 0, 0, pageWidthPt, pageHeightPt, undefined, 'FAST');
  }

  const blob = pdf.output('blob');
  triggerBrowserBlobDownload(blob, filename);
  return {
    success: true,
    byteLength: blob.size,
    pageCount: pageElements.length,
  };
}

/**
 * Captures rendered A4 invoice page elements into a single crisp high-resolution PNG and downloads it.
 */
export async function exportInvoicePagesToPng(
  pageElements: HTMLElement[],
  filename: string
): Promise<{ success: boolean; byteLength: number; width: number; height: number }> {
  if (!pageElements.length) {
    throw new Error('No invoice pages available for PNG export.');
  }

  await waitForPageImages(pageElements);

  const html2canvasMod = await import('html2canvas-pro');
  const html2canvas = html2canvasMod.default;

  const canvases: HTMLCanvasElement[] = [];
  for (const el of pageElements) {
    const canvas = await html2canvas(el, {
      scale: 2,
      useCORS: true,
      allowTaint: false,
      backgroundColor: '#FFFFFF',
      logging: false,
      windowWidth: el.scrollWidth || 794,
      windowHeight: el.scrollHeight || 1123,
    });
    canvases.push(canvas);
  }

  let finalCanvas: HTMLCanvasElement;
  if (canvases.length === 1) {
    finalCanvas = canvases[0];
  } else {
    const gap = 24;
    const maxWidth = Math.max(...canvases.map((c) => c.width));
    const totalHeight = canvases.reduce((sum, c) => sum + c.height, 0) + gap * (canvases.length - 1);
    finalCanvas = document.createElement('canvas');
    finalCanvas.width = maxWidth;
    finalCanvas.height = totalHeight;
    const ctx = finalCanvas.getContext('2d');
    if (!ctx) throw new Error('Unable to initialize 2D canvas for PNG export.');
    ctx.fillStyle = '#EDF4F1';
    ctx.fillRect(0, 0, maxWidth, totalHeight);
    let yOffset = 0;
    for (const c of canvases) {
      ctx.drawImage(c, 0, yOffset);
      yOffset += c.height + gap;
    }
  }

  const blob = await new Promise<Blob>((resolve, reject) => {
    finalCanvas.toBlob((b) => {
      if (b) resolve(b);
      else reject(new Error('Failed to encode PNG image.'));
    }, 'image/png', 1.0);
  });

  triggerBrowserBlobDownload(blob, filename);
  return {
    success: true,
    byteLength: blob.size,
    width: finalCanvas.width,
    height: finalCanvas.height,
  };
}
