/**
 * SLATE POS — Camera & External Barcode Scanner Modal
 * Supports native BarcodeDetector API with @zxing/browser fallback,
 * rear/webcam selection, stream cleanup, and USB/Bluetooth HID scanner entry.
 */

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { BrowserMultiFormatReader, IScannerControls } from '@zxing/browser';
import { Camera, X, AlertCircle, RefreshCw, Barcode, CheckCircle2 } from 'lucide-react';
import { validateBarcodeValue } from '../../lib/subdomain';
import { Button } from '../common/Button';

interface BarcodeScannerModalProps {
  isOpen: boolean;
  onClose: () => void;
  onScan: (barcode: string, meta?: { source: 'CAMERA' | 'EXTERNAL_SCANNER' | 'MANUAL'; format?: string }) => void;
  title?: string;
}

export const BarcodeScannerModal: React.FC<BarcodeScannerModalProps> = ({
  isOpen,
  onClose,
  onScan,
  title = 'Scan Barcode / QR',
}) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [isScanning, setIsScanning] = useState(false);
  const [scannerEngine, setScannerEngine] = useState<'NATIVE' | 'ZXING' | null>(null);
  const [manualCode, setManualCode] = useState('');
  const [validationNotice, setValidationNotice] = useState<string | null>(null);

  const streamRef = useRef<MediaStream | null>(null);
  const animFrameRef = useRef<number | null>(null);
  const zxingControlsRef = useRef<IScannerControls | null>(null);
  const isMountedRef = useRef(true);
  const lastScanRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });
  const scanningActiveRef = useRef(false);

  const stopCamera = useCallback(() => {
    scanningActiveRef.current = false;
    if (zxingControlsRef.current) {
      try {
        zxingControlsRef.current.stop();
      } catch {
        // Ignore stop errors on unmounted stream
      }
      zxingControlsRef.current = null;
    }
    if (animFrameRef.current !== null) {
      cancelAnimationFrame(animFrameRef.current);
      animFrameRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // Ignore track stop failure
        }
      });
      streamRef.current = null;
    }
    if (videoRef.current) {
      try {
        videoRef.current.srcObject = null;
      } catch {
        // Ignore cleanup failure
      }
    }
    if (isMountedRef.current) {
      setIsScanning(false);
    }
  }, []);

  const emitScan = useCallback(
    (rawCode: string, source: 'CAMERA' | 'EXTERNAL_SCANNER' | 'MANUAL', explicitFormat?: string) => {
      const trimmed = String(rawCode || '').trim();
      if (!trimmed) return;

      const now = Date.now();
      if (lastScanRef.current.code === trimmed && now - lastScanRef.current.at < 1500) {
        return; // Suppress rapid duplicate HID/camera bounce
      }

      const check = validateBarcodeValue(trimmed, explicitFormat);
      if (!check.valid) {
        setValidationNotice(check.error || 'Invalid barcode format');
        return;
      }

      lastScanRef.current = { code: check.normalized, at: now };
      setValidationNotice(null);
      stopCamera();
      onScan(check.normalized, { source, format: explicitFormat || check.detectedFormat });
      onClose();
    },
    [onClose, onScan, stopCamera]
  );

  const mapCameraError = (err: any): string => {
    const name = String(err?.name || '');
    const msg = String(err?.message || '').toLowerCase();
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || msg.includes('permission')) {
      return 'Camera permission was denied. Allow camera access in browser settings or use an external USB/Bluetooth scanner below.';
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || msg.includes('not found')) {
      return 'No camera device detected on this terminal. You can still scan with an external USB/Bluetooth scanner or enter the code below.';
    }
    if (name === 'NotReadableError' || msg.includes('in use') || msg.includes('could not start')) {
      return 'Camera is busy or used by another application. Close other camera apps or enter the barcode manually below.';
    }
    return err?.message || 'Unable to access camera. Please use manual entry or an external scanner below.';
  };

  const startCamera = useCallback(async () => {
    stopCamera();
    if (!isMountedRef.current) return;
    setError(null);
    setValidationNotice(null);

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setError('Live camera API is unavailable in this browser/context. Use an external scanner or type the barcode below.');
      return;
    }

    let stream: MediaStream;
    try {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        });
      } catch (primaryErr: any) {
        if (primaryErr?.name === 'OverconstrainedError' || primaryErr?.name === 'ConstraintNotSatisfiedError') {
          stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        } else {
          throw primaryErr;
        }
      }
    } catch (err: any) {
      if (isMountedRef.current) {
        setError(mapCameraError(err));
        setIsScanning(false);
      }
      return;
    }

    if (!isMountedRef.current || !videoRef.current) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }

    streamRef.current = stream;
    videoRef.current.srcObject = stream;
    try {
      await videoRef.current.play();
    } catch {
      // Autoplay might wait briefly for user gesture
    }

    scanningActiveRef.current = true;
    setIsScanning(true);

    // Path A: Native BarcodeDetector API (fast hardware-accelerated decoding where available)
    if (typeof window !== 'undefined' && 'BarcodeDetector' in window) {
      try {
        const BarcodeDetectorCtor = (window as any).BarcodeDetector;
        const detector = new BarcodeDetectorCtor({
          formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'qr_code'],
        });
        setScannerEngine('NATIVE');

        const tick = async () => {
          if (!scanningActiveRef.current || !videoRef.current) return;
          try {
            if (videoRef.current.readyState >= 2) {
              const detected = await detector.detect(videoRef.current);
              if (detected && detected.length > 0 && detected[0]?.rawValue) {
                const rawFmt = String(detected[0].format || '').toUpperCase().replace(/[-_]/g, '');
                emitScan(detected[0].rawValue, 'CAMERA', rawFmt || undefined);
                return;
              }
            }
          } catch {
            // Continue polling frames on transient decode miss
          }
          if (scanningActiveRef.current) {
            animFrameRef.current = requestAnimationFrame(tick);
          }
        };
        animFrameRef.current = requestAnimationFrame(tick);
        return;
      } catch {
        // Fall through cleanly to @zxing/browser
      }
    }

    // Path B: @zxing/browser fallback (Firefox, Safari, older Chromium)
    try {
      setScannerEngine('ZXING');
      const reader = new BrowserMultiFormatReader();
      const controls = await reader.decodeFromStream(stream, videoRef.current, (result, _err, ctrl) => {
        if (!scanningActiveRef.current) {
          ctrl?.stop();
          return;
        }
        if (result) {
          const text = result.getText();
          const fmt = result.getBarcodeFormat()?.toString();
          if (text) {
            emitScan(text, 'CAMERA', fmt);
          }
        }
      });
      zxingControlsRef.current = controls;
    } catch (err: any) {
      if (isMountedRef.current) {
        setError(mapCameraError(err));
        stopCamera();
      }
    }
  }, [emitScan, stopCamera]);

  useEffect(() => {
    isMountedRef.current = true;
    if (isOpen) {
      startCamera();
    } else {
      stopCamera();
    }
    return () => {
      isMountedRef.current = false;
      stopCamera();
    };
  }, [isOpen, startCamera, stopCamera]);

  if (!isOpen) return null;

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualCode.trim()) return;
    emitScan(manualCode.trim(), 'EXTERNAL_SCANNER');
    setManualCode('');
  };

  const handleScannerKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Tab' && manualCode.trim()) {
      e.preventDefault();
      emitScan(manualCode.trim(), 'EXTERNAL_SCANNER');
      setManualCode('');
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div className="bg-white rounded-2xl shadow-2xl max-w-md w-full overflow-hidden border border-[#84B3CE]/30">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 bg-[#16587B] text-white">
          <div className="flex items-center space-x-2">
            <Camera className="w-5 h-5 text-[#F5EEDD]" />
            <div>
              <h3 className="font-semibold text-base leading-tight">{title}</h3>
              {scannerEngine && isScanning && (
                <p className="text-[10px] text-[#F5EEDD]/80 flex items-center gap-1 mt-0.5">
                  <CheckCircle2 className="w-3 h-3" />
                  <span>
                    {scannerEngine === 'NATIVE' ? 'Live Hardware Scanner Active' : 'ZXing Optical Scanner Active'}
                  </span>
                </p>
              )}
            </div>
          </div>
          <Button
            variant="icon-dark"
            size="icon-sm"
            onClick={() => {
              stopCamera();
              onClose();
            }}
            aria-label="Close scanner"
          >
            <X className="w-5 h-5" />
          </Button>
        </div>

        {/* Content */}
        <div className="p-6 space-y-4">
          {error ? (
            <div className="p-4 bg-amber-50 border border-amber-200 rounded-xl text-amber-800 text-sm space-y-3">
              <div className="flex items-start space-x-3">
                <AlertCircle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
                <div>
                  <p className="font-medium">Camera Unavailable</p>
                  <p className="text-xs mt-0.5">{error}</p>
                </div>
              </div>
              <Button
                variant="secondary"
                size="xs"
                leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
                onClick={startCamera}
              >
                Retry Camera
              </Button>
            </div>
          ) : (
            <div className="relative aspect-video bg-black rounded-xl overflow-hidden flex items-center justify-center">
              <video ref={videoRef} playsInline muted className="w-full h-full object-cover" />
              <div className="absolute inset-0 border-2 border-dashed border-[#84B3CE]/70 rounded-xl m-7 pointer-events-none flex items-center justify-center">
                <div className="w-48 h-1 bg-[#84B3CE] animate-pulse rounded-full shadow-[0_0_12px_rgba(132,179,206,0.9)]" />
              </div>
              {!isScanning && (
                <div className="absolute inset-0 bg-black/60 flex items-center justify-center text-white text-sm">
                  Initializing camera...
                </div>
              )}
            </div>
          )}

          {validationNotice && (
            <div className="p-2.5 bg-rose-50 border border-rose-200 rounded-lg text-rose-700 text-xs font-medium">
              {validationNotice}
            </div>
          )}

          {/* External USB/Bluetooth Scanner or Manual Barcode Fallback */}
          <form onSubmit={handleManualSubmit} className="space-y-2 pt-2 border-t border-gray-100">
            <label className="block text-xs font-medium text-gray-700">
              External USB / Bluetooth Scanner or Manual Code (Enter / Tab)
            </label>
            <div className="flex space-x-2">
              <div className="relative flex-1">
                <Barcode className="absolute left-3 top-2.5 w-4 h-4 text-gray-400" />
                <input
                  type="text"
                  value={manualCode}
                  onChange={(e) => {
                    setManualCode(e.target.value);
                    if (validationNotice) setValidationNotice(null);
                  }}
                  onKeyDown={handleScannerKeyDown}
                  placeholder="Focus here & scan or type barcode..."
                  className="w-full pl-9 pr-3 py-2 border border-gray-300 rounded-xl text-sm focus:ring-2 focus:ring-[#16587B] focus:border-transparent"
                  autoFocus
                />
              </div>
              <Button type="submit" variant="primary" size="sm">
                Lookup
              </Button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
};
