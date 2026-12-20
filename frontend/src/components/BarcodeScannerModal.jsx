import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Html5Qrcode } from 'html5-qrcode';
import { X, Camera, Upload, ScanLine, AlertCircle, CheckCircle, RefreshCw, Zap, ZoomIn } from 'lucide-react';

const PREFERRED_FORMATS = [
  'code_128',
  'code_39',
  'ean_13',
  'ean_8',
  'upc_a',
  'upc_e',
  'itf',
  'qr_code',
  'data_matrix'
];

function pickBestDetectedCode(detections, preferImei) {
  if (!Array.isArray(detections) || detections.length === 0) return '';
  const values = detections
    .map((d) => String(d?.rawValue || '').trim())
    .filter(Boolean);
  if (values.length === 0) return '';
  if (preferImei) {
    const imei = values.find((v) => /^\d{15}$/.test(v));
    if (imei) return imei;
  }
  return values[0];
}

function getActiveVideoElement(elementId) {
  const container = document.getElementById(elementId);
  return container ? container.querySelector('video') : null;
}

function getActiveVideoTrack(elementId) {
  const video = getActiveVideoElement(elementId);
  const stream = video?.srcObject;
  if (stream && typeof stream.getVideoTracks === 'function') {
    return stream.getVideoTracks()[0] || null;
  }
  return null;
}

async function createNativeBarcodeDetector() {
  if (typeof window === 'undefined' || typeof window.BarcodeDetector !== 'function') {
    return null;
  }
  try {
    const supported = typeof window.BarcodeDetector.getSupportedFormats === 'function'
      ? await window.BarcodeDetector.getSupportedFormats()
      : PREFERRED_FORMATS;
    const formats = PREFERRED_FORMATS.filter((f) => supported.includes(f));
    return formats.length > 0
      ? new window.BarcodeDetector({ formats })
      : new window.BarcodeDetector();
  } catch {
    return null;
  }
}

function playScanBeep() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(1120, ctx.currentTime);
    gain.gain.setValueAtTime(0.12, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.11);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.12);
    setTimeout(() => {
      ctx.close?.().catch(() => {});
    }, 200);
  } catch {
    // Ignore audio context restrictions
  }
}

function stopMediaTracksInContainer(elementId) {
  try {
    const container = document.getElementById(elementId);
    if (!container) return;
    const videos = container.querySelectorAll('video');
    videos.forEach((video) => {
      const stream = video.srcObject;
      if (stream && typeof stream.getTracks === 'function') {
        stream.getTracks().forEach((track) => {
          try {
            track.stop();
          } catch (err) {
            console.debug('Failed to stop media track:', err);
          }
        });
      }
      video.srcObject = null;
    });
  } catch (err) {
    console.debug('Failed to inspect scanner video elements:', err);
  }
}

function BarcodeScannerInner({
  onClose,
  onScan,
  title = 'Scan Product Barcode / QR',
  closeOnScan = false,
  allowContinuousToggle = false,
  preferImei
}) {
  const shouldPreferImei = preferImei ?? /imei|serial/i.test(title);
  const readerId = `bizmanager-barcode-reader-${useId().replace(/:/g, '')}`;
  const scannerRef = useRef(null);
  const stopPromiseRef = useRef(null);
  const unmountedRef = useRef(false);
  const isClosingRef = useRef(false);
  const startSeqRef = useRef(0);
  const lastScanRef = useRef({ code: '', time: 0 });
  const fileInputRef = useRef(null);
  const photoCaptureRef = useRef(null);
  const nativeTimerRef = useRef(null);
  const nativeBusyRef = useRef(false);
  const zoomCapsRef = useRef(null);

  // Keep latest callbacks in refs so long-lived scanner callbacks never read stale state
  const onScanRef = useRef(onScan);
  const onCloseRef = useRef(onClose);
  const closeOnScanRef = useRef(closeOnScan);
  const preferImeiRef = useRef(shouldPreferImei);

  const [keepOpen, setKeepOpen] = useState(false);
  const keepOpenRef = useRef(keepOpen);

  useEffect(() => {
    onScanRef.current = onScan;
  }, [onScan]);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    closeOnScanRef.current = closeOnScan;
  }, [closeOnScan]);

  useEffect(() => {
    preferImeiRef.current = shouldPreferImei;
  }, [shouldPreferImei]);

  useEffect(() => {
    keepOpenRef.current = keepOpen;
  }, [keepOpen]);

  const [cameraError, setCameraError] = useState('');
  const [cameraActive, setCameraActive] = useState(false);
  const [lastScanned, setLastScanned] = useState('');
  const [manualCode, setManualCode] = useState('');
  const [isClosing, setIsClosing] = useState(false);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [zoomSupported, setZoomSupported] = useState(false);
  const [zoomLevel, setZoomLevel] = useState(1);

  const clearNativeDetectorLoop = useCallback(() => {
    if (nativeTimerRef.current) {
      clearInterval(nativeTimerRef.current);
      nativeTimerRef.current = null;
    }
    nativeBusyRef.current = false;
  }, []);

  const stopScanner = useCallback(async () => {
    startSeqRef.current += 1;
    clearNativeDetectorLoop();
    if (stopPromiseRef.current) {
      return stopPromiseRef.current;
    }

    const runStop = (async () => {
      if (!unmountedRef.current) {
        setCameraActive(false);
        setTorchOn(false);
        setTorchSupported(false);
        setZoomSupported(false);
        setZoomLevel(1);
      }
      const inst = scannerRef.current;
      if (inst) {
        try {
          const state = typeof inst.getState === 'function' ? inst.getState() : null;
          // Html5QrcodeScannerState: 2 = SCANNING, 3 = PAUSED
          if (inst.isScanning || state === 2 || state === 3) {
            await inst.stop();
          }
        } catch (err) {
          console.debug('Scanner stop cleanup ignored:', err);
        }
        try {
          inst.clear();
        } catch (err) {
          console.debug('Scanner clear cleanup ignored:', err);
        }
      }
      stopMediaTracksInContainer(readerId);
    })();

    stopPromiseRef.current = runStop;
    try {
      await runStop;
    } finally {
      stopPromiseRef.current = null;
    }
  }, [clearNativeDetectorLoop, readerId]);

  const handleClose = useCallback(async () => {
    if (isClosingRef.current) return;
    isClosingRef.current = true;
    setIsClosing(true);
    unmountedRef.current = true;
    await stopScanner();
    onCloseRef.current?.();
  }, [stopScanner]);

  const handleDecoded = useCallback(
    async (decodedText) => {
      if (unmountedRef.current) return;
      const code = String(decodedText || '').trim();
      if (!code) return;

      const now = Date.now();
      if (lastScanRef.current.code === code && now - lastScanRef.current.time < 1500) {
        return;
      }
      lastScanRef.current = { code, time: now };
      setLastScanned(code);
      playScanBeep();

      const shouldAutoClose = closeOnScanRef.current && !keepOpenRef.current;
      if (shouldAutoClose) {
        unmountedRef.current = true;
        isClosingRef.current = true;
        setIsClosing(true);
        await stopScanner();
        onScanRef.current?.(code);
        onCloseRef.current?.();
        return;
      }

      onScanRef.current?.(code);
    },
    [stopScanner]
  );

  const enhanceCameraTrackAndDetector = useCallback(async (activeSeq) => {
    const track = getActiveVideoTrack(readerId);
    if (track && typeof track.getCapabilities === 'function') {
      try {
        const caps = track.getCapabilities();
        const advanced = [];
        if (Array.isArray(caps.focusMode) && caps.focusMode.includes('continuous')) {
          advanced.push({ focusMode: 'continuous' });
        }

        const constraints = {};
        if (caps.width?.max >= 1280) {
          constraints.width = { ideal: Math.min(1920, caps.width.max) };
        }
        if (caps.height?.max >= 720) {
          constraints.height = { ideal: Math.min(1080, caps.height.max) };
        }

        if (caps.zoom && typeof caps.zoom.max === 'number' && caps.zoom.max > 1) {
          zoomCapsRef.current = caps.zoom;
          if (!unmountedRef.current) setZoomSupported(true);
          const defaultZoom = preferImeiRef.current
            ? Math.min(caps.zoom.max, Math.max(caps.zoom.min || 1, 1.8))
            : Math.max(caps.zoom.min || 1, 1);
          if (defaultZoom > 1) {
            advanced.push({ zoom: defaultZoom });
            if (!unmountedRef.current) setZoomLevel(defaultZoom);
          }
        }

        if (caps.torch && !unmountedRef.current) {
          setTorchSupported(true);
        }

        if (advanced.length > 0) {
          constraints.advanced = advanced;
        }
        if (Object.keys(constraints).length > 0) {
          await track.applyConstraints(constraints).catch(() => {});
        }
      } catch {
        // Device does not expose camera capabilities/constraints
      }
    }

    // Fast parallel pass using browser native BarcodeDetector on the full HD video stream
    const detector = await createNativeBarcodeDetector();
    if (!detector || unmountedRef.current || startSeqRef.current !== activeSeq) return;

    clearNativeDetectorLoop();
    nativeTimerRef.current = setInterval(async () => {
      if (unmountedRef.current || startSeqRef.current !== activeSeq || nativeBusyRef.current) return;
      const video = getActiveVideoElement(readerId);
      if (!video || video.readyState < 2 || !video.videoWidth) return;
      nativeBusyRef.current = true;
      try {
        const hits = await detector.detect(video);
        const best = pickBestDetectedCode(hits, preferImeiRef.current);
        if (best && !unmountedRef.current && startSeqRef.current === activeSeq) {
          handleDecoded(best);
        }
      } catch {
        // Ignore single-frame detection errors
      } finally {
        nativeBusyRef.current = false;
      }
    }, 180);
  }, [clearNativeDetectorLoop, handleDecoded, readerId]);

  const toggleTorch = async () => {
    const track = getActiveVideoTrack(readerId);
    if (!track) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({ advanced: [{ torch: next }] });
      setTorchOn(next);
    } catch {
      // Ignore if torch control fails mid-stream
    }
  };

  const toggleZoom = async () => {
    const track = getActiveVideoTrack(readerId);
    const zCaps = zoomCapsRef.current;
    if (!track || !zCaps) return;
    const nextZoom = zoomLevel > 1.3 ? 1 : Math.min(zCaps.max, Math.max(zCaps.min || 1, 2));
    try {
      await track.applyConstraints({ advanced: [{ zoom: nextZoom }] });
      setZoomLevel(nextZoom);
    } catch {
      // Ignore if zoom fails mid-stream
    }
  };

  const startCamera = useCallback(async () => {
    const seq = ++startSeqRef.current;
    await stopScanner();
    if (unmountedRef.current) return;
    // Restore seq after stopScanner bumped it so this invocation owns the current session
    startSeqRef.current = seq + 1;
    const activeSeq = startSeqRef.current;

    let inst = scannerRef.current;
    if (!inst) {
      inst = new Html5Qrcode(readerId, {
        experimentalFeatures: { useBarCodeDetectorIfSupported: true }
      });
      scannerRef.current = inst;
    }

    const scanConfig = {
      fps: 12,
      qrbox: (viewW, viewH) => ({
        width: Math.max(220, Math.min(340, Math.floor(viewW * 0.9))),
        height: Math.max(110, Math.min(180, Math.floor(viewH * 0.45)))
      })
    };

    setCameraError('');
    try {
      await inst.start(
        { facingMode: 'environment' },
        scanConfig,
        (decodedText) => {
          if (!unmountedRef.current) {
            handleDecoded(decodedText);
          }
        },
        () => {}
      );
      if (unmountedRef.current || startSeqRef.current !== activeSeq) {
        await stopScanner();
        return;
      }
      setCameraActive(true);
      enhanceCameraTrackAndDetector(activeSeq);
    } catch (firstErr) {
      if (unmountedRef.current || startSeqRef.current !== activeSeq) {
        await stopScanner();
        return;
      }
      try {
        const cams = await Html5Qrcode.getCameras();
        if (unmountedRef.current || startSeqRef.current !== activeSeq) {
          await stopScanner();
          return;
        }
        if (cams && cams.length > 0) {
          const backCam = cams.find((c) => /back|rear|environment/i.test(c.label || '')) || cams[0];
          await inst.start(
            backCam.id,
            scanConfig,
            (decodedText) => {
              if (!unmountedRef.current) {
                handleDecoded(decodedText);
              }
            },
            () => {}
          );
          if (unmountedRef.current || startSeqRef.current !== activeSeq) {
            await stopScanner();
            return;
          }
          setCameraActive(true);
          enhanceCameraTrackAndDetector(activeSeq);
        } else {
          setCameraError('No webcam detected. You can upload a barcode/QR image or enter a SKU below.');
        }
      } catch {
        if (!unmountedRef.current && startSeqRef.current === activeSeq) {
          setCameraError(
            firstErr?.message?.includes('Permission')
              ? 'Camera permission denied. Allow camera access or upload a barcode/QR image below.'
              : 'Camera unavailable on this device/browser. Upload a barcode/QR image or type a SKU below.'
          );
        }
      }
    }
  }, [enhanceCameraTrackAndDetector, handleDecoded, readerId, stopScanner]);

  useEffect(() => {
    unmountedRef.current = false;
    startCamera();

    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        handleClose();
      }
    };
    const handleUnload = () => {
      unmountedRef.current = true;
      stopMediaTracksInContainer(readerId);
      const inst = scannerRef.current;
      if (inst && inst.isScanning) {
        inst.stop().catch(() => {});
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('pagehide', handleUnload);
    window.addEventListener('beforeunload', handleUnload);

    return () => {
      unmountedRef.current = true;
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('pagehide', handleUnload);
      window.removeEventListener('beforeunload', handleUnload);
      stopScanner();
    };
  }, [handleClose, readerId, startCamera, stopScanner]);

  const handleImageUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file || !scannerRef.current) return;
    setCameraError('');
    try {
      await stopScanner();
      if (unmountedRef.current) return;

      // Try native BarcodeDetector first on high-res image (much sharper for tiny Redmi/1D IMEI stickers)
      let decoded = '';
      const detector = await createNativeBarcodeDetector();
      if (detector && typeof createImageBitmap === 'function') {
        try {
          const bitmap = await createImageBitmap(file);
          try {
            const hits = await detector.detect(bitmap);
            decoded = pickBestDetectedCode(hits, preferImeiRef.current);
          } finally {
            bitmap.close?.();
          }
        } catch {
          // Fall back to Html5Qrcode scanFile
        }
      }

      if (!decoded) {
        decoded = await scannerRef.current.scanFile(file, true);
      }
      await handleDecoded(decoded);
    } catch {
      if (!unmountedRef.current) {
        setCameraError('Could not detect a readable barcode or QR code in that photo. Move slightly back or turn on Flash.');
      }
    } finally {
      e.target.value = '';
    }
  };

  const handleManualSubmit = async (e) => {
    e.preventDefault();
    if (!manualCode.trim()) return;
    const code = manualCode.trim();
    setManualCode('');
    await handleDecoded(code);
  };

  return (
    <div className="modal-backdrop" onClick={handleClose}>
      <div className="modal-content" style={{ maxWidth: '500px', borderRadius: '16px' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header" style={{ padding: '14px 20px' }}>
          <div className="flex-align-gap">
            <ScanLine size={18} className="text-primary" />
            <h3 className="m-0">{title}</h3>
          </div>
          <button type="button" className="modal-close-btn" onClick={handleClose} disabled={isClosing} aria-label="Close scanner">
            <X size={18} />
          </button>
        </div>

        <div className="modal-body" style={{ padding: '18px 20px' }}>
          <div
            id={readerId}
            style={{
              width: '100%',
              minHeight: '220px',
              background: '#0f172a',
              borderRadius: '12px',
              overflow: 'hidden'
            }}
          />

          {cameraActive && (
            <div className="alert alert-info" style={{ padding: '8px 12px', fontSize: '0.82rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                <Camera size={15} /> Hold phone ~15cm back so the IMEI barcode stays sharp.
              </span>
              {(torchSupported || zoomSupported) && (
                <div style={{ display: 'inline-flex', gap: '6px' }}>
                  {zoomSupported && (
                    <button
                      type="button"
                      className={`btn btn-sm ${zoomLevel > 1.3 ? 'btn-primary' : 'btn-outline'}`}
                      onClick={toggleZoom}
                      style={{ padding: '3px 8px', fontSize: '0.75rem' }}
                    >
                      <ZoomIn size={13} /> {zoomLevel > 1.3 ? `${zoomLevel.toFixed(1)}x` : '1x'}
                    </button>
                  )}
                  {torchSupported && (
                    <button
                      type="button"
                      className={`btn btn-sm ${torchOn ? 'btn-primary' : 'btn-outline'}`}
                      onClick={toggleTorch}
                      style={{ padding: '3px 8px', fontSize: '0.75rem' }}
                    >
                      <Zap size={13} /> {torchOn ? 'Flash On' : 'Flash'}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {cameraError && (
            <div className="alert alert-warning" style={{ fontSize: '0.82rem' }}>
              <AlertCircle size={16} />
              <span>{cameraError}</span>
            </div>
          )}

          {lastScanned && (
            <div className="alert alert-success" style={{ padding: '8px 12px', fontSize: '0.84rem' }}>
              <CheckCircle size={15} />
              <span>Scanned Code: <strong>{lastScanned}</strong></span>
            </div>
          )}

          {allowContinuousToggle && closeOnScan && (
            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                fontSize: '0.82rem',
                color: 'var(--text-muted, #475569)',
                marginBottom: '10px',
                cursor: 'pointer'
              }}
            >
              <input
                type="checkbox"
                checked={keepOpen}
                onChange={(e) => setKeepOpen(e.target.checked)}
              />
              Keep camera open for multiple scans
            </label>
          )}

          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
            <input
              ref={photoCaptureRef}
              type="file"
              accept="image/*"
              capture="environment"
              onChange={handleImageUpload}
              style={{ display: 'none' }}
            />
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => photoCaptureRef.current?.click()}
              title="Use your phone's 12MP camera for tiny IMEI stickers"
            >
              <Camera size={15} /> Snap HD Photo
            </button>

            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              onChange={handleImageUpload}
              style={{ display: 'none' }}
            />
            <button
              type="button"
              className="btn btn-outline"
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload size={15} /> Image File
            </button>

            {!cameraActive && !isClosing && (
              <button
                type="button"
                className="btn btn-outline"
                onClick={startCamera}
              >
                <RefreshCw size={15} /> Restart Camera
              </button>
            )}

            <form onSubmit={handleManualSubmit} style={{ display: 'flex', gap: '6px', flex: '1 1 180px', minWidth: 0 }}>
              <input
                type="text"
                placeholder="Or enter / USB-scan SKU..."
                value={manualCode}
                onChange={(e) => setManualCode(e.target.value)}
                style={{ flex: 1 }}
              />
              <button type="submit" className="btn btn-primary">
                Add
              </button>
            </form>
          </div>
        </div>

        <div className="modal-footer" style={{ padding: '12px 20px' }}>
          <button type="button" className="btn btn-outline" onClick={handleClose} disabled={isClosing}>
            {isClosing ? 'Stopping Camera...' : 'Done Scanning'}
          </button>
        </div>
      </div>
    </div>
  );
}

export default function BarcodeScannerModal(props) {
  if (!props.isOpen) return null;
  return <BarcodeScannerInner {...props} />;
}
