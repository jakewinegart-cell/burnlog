/* BurnLog — client-side OCR for workout summary photos.
 * Uses vendored Tesseract.js (Apache-2.0) so GitHub Pages needs no API key or server.
 * BLOCR.recognize(file, onProgress) -> { text, confidence }
 */
(function (root) {
  'use strict';

  const MAX_EDGE = 1600;
  let workerPromise = null;
  let scriptPromise = null;

  function asset(path) {
    try { return new URL(path, root.location.href).href; }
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
      s.onerror = () => reject(new Error('Could not load the text reader.'));
      document.head.appendChild(s);
    });
    return scriptPromise;
  }

  function loadImage(file) {
    if (root.createImageBitmap) {
      return createImageBitmap(file).catch(() => loadImageFallback(file));
    }
    return loadImageFallback(file);
  }

  function loadImageFallback(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('That file is not a readable image.')); };
      img.src = url;
    });
  }

  function drawToCanvas(img) {
    const w = img.width || img.naturalWidth, h = img.height || img.naturalHeight;
    if (!(w > 8 && h > 8)) throw new Error('That image is too small to read.');
    const scale = Math.min(1, MAX_EDGE / Math.max(w, h));
    const cw = Math.max(1, Math.round(w * scale)), ch = Math.max(1, Math.round(h * scale));
    const canvas = document.createElement('canvas');
    canvas.width = cw; canvas.height = ch;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, cw, ch);
    return { canvas, ctx, w: cw, h: ch };
  }

  function preprocess(canvas, ctx, w, h) {
    const img = ctx.getImageData(0, 0, w, h);
    const d = img.data;
    let sum = 0, n = 0;
    for (let i = 0; i < d.length; i += 16) { // sample
      sum += Math.max(d[i], d[i + 1], d[i + 2]);
      n++;
    }
    const avg = sum / Math.max(n, 1);
    const invert = avg < 118; // Peloton / dark console screenshots
    let min = 255, max = 0;
    const gray = new Uint8ClampedArray(w * h);
    for (let i = 0, p = 0; i < d.length; i += 4, p++) {
      // Max channel keeps red/cyan UI labels bright on dark Peloton and console screens.
      let y = Math.max(d[i], d[i + 1], d[i + 2]);
      if (invert) y = 255 - y;
      gray[p] = y;
      if (y < min) min = y;
      if (y > max) max = y;
    }
    const span = Math.max(24, max - min);
    for (let i = 0, p = 0; i < d.length; i += 4, p++) {
      let y = (gray[p] - min) * 255 / span;
      y = y < 0 ? 0 : y > 255 ? 255 : y;
      // mild contrast curve
      y = ((y / 255 - 0.5) * 1.25 + 0.5) * 255;
      y = y < 0 ? 0 : y > 255 ? 255 : y;
      d[i] = d[i + 1] = d[i + 2] = y;
      d[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    return { invert, avgLuma: avg };
  }

  async function getWorker(onProgress) {
    if (workerPromise) return workerPromise;
    workerPromise = (async () => {
      onProgress && onProgress({ status: 'loading', message: 'Loading text reader…', progress: 0.05 });
      await loadScript(asset('vendor/tesseract.min.js?v=fit3'));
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

  async function recognize(file, onProgress) {
    if (!file) throw new Error('No photo selected.');
    if (file.size > 20 * 1024 * 1024) throw new Error('That photo is too large. Try a screenshot or a closer crop.');
    onProgress && onProgress({ status: 'preparing', message: 'Preparing photo…', progress: 0.02 });
    const img = await loadImage(file);
    const { canvas, ctx, w, h } = drawToCanvas(img);
    if (img.close) try { img.close(); } catch (e) {}
    preprocess(canvas, ctx, w, h);
    const worker = await getWorker(onProgress);
    onProgress && onProgress({ status: 'recognizing', message: 'Reading summary…', progress: 0.28 });
    const result = await worker.recognize(canvas);
    const text = (result && result.data && result.data.text) || '';
    const confidence = result && result.data && typeof result.data.confidence === 'number' ? result.data.confidence : null;
    onProgress && onProgress({ status: 'done', message: 'Reading complete', progress: 1 });
    return { text, confidence, canvas };
  }

  async function terminate() {
    if (!workerPromise) return;
    try { const w = await workerPromise; await w.terminate(); } catch (e) {}
    workerPromise = null;
  }

  root.BLOCR = { recognize, terminate, preprocess, loadImage };
})(window);
