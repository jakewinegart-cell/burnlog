/* BurnLog — client-side OCR for workout summary photos.
 * Uses vendored Tesseract.js (Apache-2.0) so GitHub Pages needs no API key or server.
 * BLOCR.recognize(file, onProgress) -> { text, confidence }
 */
(function (root) {
  'use strict';

  const MAX_EDGE = 1800;
  const MIN_EDGE = 900;
  let workerPromise = null;
  let scriptPromise = null;

  function appRoot() {
    const el = document.querySelector('script[src*="js/ocr.js"]');
    if (el && el.src) return new URL('..', el.src).href;
    try { return new URL('.', root.location.href).href; }
    catch (e) { return ''; }
  }

  function asset(path) {
    try { return new URL(path, appRoot() || root.location.href).href; }
    catch (e) { return path; }
  }

  function loadScript(src) {
    if (root.Tesseract) return Promise.resolve();
    if (scriptPromise) return scriptPromise;
    scriptPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => { scriptPromise = null; reject(new Error('Could not load the text reader. Check your connection and try again.')); };
      document.head.appendChild(s);
    });
    return scriptPromise;
  }

  function loadImage(file) {
    if (root.createImageBitmap) {
      return createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() =>
        createImageBitmap(file).catch(() => loadImageFallback(file)));
    }
    return loadImageFallback(file);
  }

  function loadImageFallback(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        const heic = /heic|heif/i.test(file.type || '') || /\.hei[cf]$/i.test(file.name || '');
        reject(new Error(heic
          ? 'This phone saved a HEIC photo that Chrome cannot open. In Camera settings switch to JPEG, or take a screenshot of the summary.'
          : 'That file is not a readable image. Try a screenshot or a JPEG photo.'));
      };
      img.src = url;
    });
  }

  function drawToCanvas(img) {
    const w = img.width || img.naturalWidth, h = img.height || img.naturalHeight;
    if (!(w > 8 && h > 8)) throw new Error('That image is too small to read.');
    let scale = Math.min(1, MAX_EDGE / Math.max(w, h));
    if (Math.max(w, h) * scale < MIN_EDGE) scale = MIN_EDGE / Math.max(w, h);
    const cw = Math.max(1, Math.round(w * scale)), ch = Math.max(1, Math.round(h * scale));
    const canvas = document.createElement('canvas');
    canvas.width = cw; canvas.height = ch;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, cw, ch);
    ctx.drawImage(img, 0, 0, cw, ch);
    return { canvas, ctx, w: cw, h: ch };
  }

  function cloneCanvas(src) {
    const c = document.createElement('canvas');
    c.width = src.width; c.height = src.height;
    c.getContext('2d').drawImage(src, 0, 0);
    return c;
  }

  function histogram(d) {
    let dark = 0, light = 0, sum = 0, n = 0;
    for (let i = 0; i < d.length; i += 16) {
      const y = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
      sum += y; n++;
      if (y < 80) dark++;
      if (y > 180) light++;
    }
    return { avg: sum / Math.max(n, 1), dark: dark / Math.max(n, 1), light: light / Math.max(n, 1) };
  }

  function preprocess(canvas, ctx, w, h, forceInvert) {
    const img = ctx.getImageData(0, 0, w, h);
    const d = img.data;
    const hist = histogram(d);
    // White-background summaries stay dark-on-light. Invert only when the frame is mostly dark
    // (Peloton / console screens), not when a light page sits in a photo.
    const invert = forceInvert != null ? !!forceInvert : (hist.dark > 0.55 && hist.light < 0.35);
    let min = 255, max = 0;
    const gray = new Uint8ClampedArray(w * h);
    for (let i = 0, p = 0; i < d.length; i += 4, p++) {
      let y = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
      // Keep saturated label colors readable on both light and dark UIs.
      y = Math.max(y, Math.max(d[i], d[i + 1], d[i + 2]) * 0.85);
      if (invert) y = 255 - y;
      gray[p] = y;
      if (y < min) min = y;
      if (y > max) max = y;
    }
    const span = Math.max(24, max - min);
    for (let i = 0, p = 0; i < d.length; i += 4, p++) {
      let y = (gray[p] - min) * 255 / span;
      y = y < 0 ? 0 : y > 255 ? 255 : y;
      y = ((y / 255 - 0.5) * 1.15 + 0.5) * 255;
      y = y < 0 ? 0 : y > 255 ? 255 : y;
      d[i] = d[i + 1] = d[i + 2] = y;
      d[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    return { invert, avgLuma: hist.avg, dark: hist.dark, light: hist.light };
  }

  async function getWorker(onProgress) {
    if (workerPromise) return workerPromise;
    workerPromise = (async () => {
      onProgress && onProgress({ status: 'loading', message: 'Loading text reader…', progress: 0.05 });
      await loadScript(asset('vendor/tesseract.min.js?v=fit4'));
      if (!root.Tesseract || !root.Tesseract.createWorker) throw new Error('Text reader failed to start.');
      const worker = await root.Tesseract.createWorker('eng', 1, {
        workerPath: asset('vendor/tesseract/worker.min.js'),
        corePath: asset('vendor/tesseract-core'),
        langPath: asset('vendor/tessdata'),
        gzip: true,
        workerBlobURL: false,
        logger: m => {
          if (!onProgress || !m) return;
          const p = typeof m.progress === 'number' ? m.progress : 0;
          if (m.status === 'recognizing text') onProgress({ status: 'recognizing', message: 'Reading summary…', progress: 0.25 + p * 0.7 });
          else if (m.status) onProgress({ status: m.status, message: statusMessage(m.status), progress: Math.min(0.24, 0.08 + p * 0.16) });
        },
      });
      await worker.setParameters({
        tessedit_pageseg_mode: '6',
        preserve_interword_spaces: '1',
      });
      return worker;
    })().catch(err => { workerPromise = null; throw err; });
    return workerPromise;
  }

  function statusMessage(status) {
    if (/lang|traineddata|load/i.test(status)) return 'Loading text reader…';
    if (/initializ/i.test(status)) return 'Starting text reader…';
    return 'Working…';
  }

  function usefulText(text) {
    return String(text || '').replace(/[^a-z0-9]/gi, '').length;
  }

  async function recognizeCanvas(worker, canvas) {
    const result = await worker.recognize(canvas);
    return {
      text: (result && result.data && result.data.text) || '',
      confidence: result && result.data && typeof result.data.confidence === 'number' ? result.data.confidence : null,
    };
  }

  async function recognize(file, onProgress) {
    if (!file) throw new Error('No photo selected.');
    onProgress && onProgress({ status: 'preparing', message: 'Preparing photo…', progress: 0.02 });
    let img;
    try { img = await loadImage(file); }
    catch (e) { throw e; }
    let drawn;
    try { drawn = drawToCanvas(img); }
    catch (e) {
      throw new Error('Could not open that photo on this phone. Try a screenshot, or a closer crop of the summary.');
    }
    if (img.close) try { img.close(); } catch (e) {}

    const original = cloneCanvas(drawn.canvas);
    const ctx = drawn.canvas.getContext('2d', { willReadFrequently: true });
    preprocess(drawn.canvas, ctx, drawn.w, drawn.h);

    const worker = await getWorker(onProgress);
    onProgress && onProgress({ status: 'recognizing', message: 'Reading summary…', progress: 0.28 });
    let best = await recognizeCanvas(worker, drawn.canvas);

    // Retry on the unprocessed image, then the inverted frame, if the first pass is weak.
    if (usefulText(best.text) < 12 || (best.confidence != null && best.confidence < 55)) {
      onProgress && onProgress({ status: 'recognizing', message: 'Trying another read…', progress: 0.7 });
      const plain = await recognizeCanvas(worker, original);
      if (usefulText(plain.text) > usefulText(best.text) || ((plain.confidence || 0) > (best.confidence || 0) && usefulText(plain.text) >= usefulText(best.text))) best = plain;
    }
    if (usefulText(best.text) < 12 || (best.confidence != null && best.confidence < 55)) {
      const inv = cloneCanvas(original);
      preprocess(inv, inv.getContext('2d', { willReadFrequently: true }), inv.width, inv.height, true);
      const flipped = await recognizeCanvas(worker, inv);
      if (usefulText(flipped.text) > usefulText(best.text)) best = flipped;
    }

    onProgress && onProgress({ status: 'done', message: 'Reading complete', progress: 1 });
    return { text: best.text, confidence: best.confidence, canvas: drawn.canvas };
  }

  async function terminate() {
    if (!workerPromise) return;
    try { const w = await workerPromise; await w.terminate(); } catch (e) {}
    workerPromise = null;
  }

  root.BLOCR = { recognize, terminate, preprocess, loadImage, appRoot, asset };
})(window);
