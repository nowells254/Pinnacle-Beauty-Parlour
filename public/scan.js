'use strict';
// ---------------------------------------------------------------------------
// BARCODES: reads a sticker with the camera. Newer Android phones can do it themselves, other devices use a reader we load once.
// A USB or Bluetooth scanner works too: it types the number into the search box and presses Enter.
// ---------------------------------------------------------------------------
// The same sticker can be read as 12 or 13 digits
const sameBar = v => { const s = String(v || '').trim().toUpperCase(); return /^\d{12}$/.test(s) ? '0' + s : s; };
const Scan = {
  async reader() {
    if ('BarcodeDetector' in window) {
      const f = await BarcodeDetector.getSupportedFormats().catch(() => []);
      if (f.includes('ean_13')) {
        const d = new BarcodeDetector({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'qr_code'].filter(x => f.includes(x)) });
        return async cv => (await d.detect(cv))[0]?.rawValue || '';
      }
    }
    if (!window.ZXing) await new Promise((ok, no) => { const s = document.createElement('script'); s.src = '/vendor/zxing.js'; s.onload = ok; s.onerror = () => { s.remove(); no(new Error('The reader could not be loaded. Check your internet, or type the number.')); }; document.head.append(s); });
    const Z = window.ZXing, r = new Z.MultiFormatReader(), F = Z.BarcodeFormat;
    r.setHints(new Map([[Z.DecodeHintType.POSSIBLE_FORMATS, [F.EAN_13, F.EAN_8, F.UPC_A, F.UPC_E, F.CODE_128, F.CODE_39, F.QR_CODE]], [Z.DecodeHintType.TRY_HARDER, true]]));
    return async cv => { try { return r.decodeWithState(new Z.BinaryBitmap(new Z.HybridBinarizer(new Z.HTMLCanvasElementLuminanceSource(cv)))).getText(); } catch { return ''; } };
  },
  // Gives the number, or '' when the person closes the window
  open(title = 'Scan the barcode') {
    return new Promise(done => {
      const from = document.activeElement;
      document.body.insertAdjacentHTML('beforeend', `<div id="scanBox" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div class="scan-in"><div class="row"><h2>${esc(title)}</h2><button type="button" class="btn btn-line" data-x>Close</button></div>
        <div class="scan-view"><video playsinline muted></video><i></i></div><p class="quiet" aria-live="polite">Starting the camera</p>
        <form class="row"><input name="n" autocomplete="off" maxlength="40" placeholder="Or type the number" aria-label="Or type the number"><button type="submit" class="btn btn-soft">Use</button></form></div></div>`);
      const box = $('#scanBox'), video = box.querySelector('video'), say = t => { box.querySelector('p').textContent = t; };
      let stream, on = true, last = '';
      const end = v => { if (!on) return; on = false; stream?.getTracks().forEach(t => t.stop()); box.remove(); document.removeEventListener('keydown', key, true); from?.focus?.(); done(String(v || '').trim().slice(0, 40)); };
      const key = e => { if (e.key === 'Escape') { e.stopPropagation(); end(''); } };
      document.addEventListener('keydown', key, true);
      box.addEventListener('click', e => { if (e.target.closest('[data-x]') || e.target === box) end(''); });
      box.querySelector('form').addEventListener('submit', e => { e.preventDefault(); const v = e.target.n.value.trim(); if (v) end(v); });
      (async () => {
        if (!navigator.mediaDevices?.getUserMedia) return say('This device has no camera we can use. Type the number instead.');
        try {
          stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } } });
        } catch (e) { return say(e.name === 'NotAllowedError' ? 'The camera is not allowed. Allow it for this site in your browser, or type the number.' : 'No camera was found. Type the number instead.'); }
        if (!on) return stream.getTracks().forEach(t => t.stop());
        video.srcObject = stream; await video.play().catch(() => {});
        let read;
        try { read = await Scan.reader(); } catch (e) { return say(e.message); }
        say('Hold the barcode inside the frame');
        const cv = document.createElement('canvas'), g = cv.getContext('2d', { willReadFrequently: true });
        while (on) {
          if (video.videoWidth) {
            const w = video.videoWidth, h = video.videoHeight, ch = Math.round(Math.min(h, w * .62)); // the middle, where the frame is
            cv.width = w; cv.height = ch; g.drawImage(video, 0, (h - ch) / 2, w, ch, 0, 0, w, ch);
            const v = await read(cv).catch(() => '');
            // Only a number that was read twice the same counts
            if (v && v === last && on) { navigator.vibrate?.(80); Sound.received(); return end(v); }
            last = v || last;
          }
          await new Promise(r => setTimeout(r, 120));
        }
      })();
    });
  }
};
