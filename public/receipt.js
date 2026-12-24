'use strict';
// ---------------------------------------------------------------------------
// RECEIPTS: drawn as one picture, so the words and amounts can't be edited like text.
// The square code opens the salon's own record, which shows if somebody changed the picture.
// ---------------------------------------------------------------------------
// 254712345678 is written the way people say it: 0712 345 678
const localPhone = v => { const m = String(v || '').replace(/[\s()-]/g, '').match(/^(?:\+?254|0)(\d{3})(\d{3})(\d{3})$/); return m ? `0${m[1]} ${m[2]} ${m[3]}` : String(v || ''); };
const Receipt = {
  title: r => r.kind === 'refund' ? 'Money given back' : 'Receipt',
  rows: r => [['Date', r.day], ['Client', r.client], ['Phone', localPhone(r.clientPhone)], ['Service', r.service], ['Worker', r.worker], ['Price', r.kind !== 'shop' && money(r.price)], ['Reward', r.discount && `- ${money(r.discount)}`], ['Tip', r.tip && money(r.tip)], ['Paid with', `${r.way} ${r.code}`.trim()], ['Served by', r.kind === 'shop' && r.by]].filter(x => x[1]),
  sum: r => [r.kind === 'refund' ? 'Given back' : r.kind === 'deposit' ? 'Deposit paid' : 'Paid', money(Math.abs(r.amount))],
  stamp: r => r.cancelled ? 'CANCELLED' : r.kind === 'refund' ? 'GIVEN BACK' : r.left ? 'PART PAID' : 'PAID IN FULL',
  picture: src => new Promise(done => { const i = new Image(); i.onload = () => done(i); i.onerror = () => done(null); i.src = src; }),

  async draw(r) {
    const W = 1080, P = 84, G = '#0F4A3A', GOLD = '#D2A75C', INK = '#14261F', QUIET = '#5b6461', serif = "'Playfair Display', Georgia, serif", sans = "'DM Sans', system-ui, sans-serif";
    await Promise.all([`600 60px ${serif}`, `500 34px ${sans}`, `700 34px ${sans}`].map(f => document.fonts.load(f).catch(() => {})));
    const logo = await this.picture(config.logoUrl || 'data:image/svg+xml,' + encodeURIComponent(emblemSvg({ name: config.name, type: config.businessType, size: 400, mini: true, pal: paletteOf(config.themeClient, 'emerald') })));
    const cv = document.createElement('canvas'); cv.width = W; cv.height = 4000;
    const g = cv.getContext('2d');
    const say = (t, x, y, font, color, align = 'left') => { g.font = font; g.fillStyle = color; g.textAlign = align; g.fillText(t, x, y); };
    const wrap = (t, font, max, most = 3) => {
      g.font = font;
      const out = ['']; 
      for (const w of String(t).split(/\s+/)) { const a = out[out.length - 1], b = a ? a + ' ' + w : w; if (g.measureText(b).width <= max || !a) out[out.length - 1] = b; else out.push(w); }
      const l = out.slice(0, most);
      if (out.length > most) l[most - 1] += ' ...';
      return l.map(x => { while (g.measureText(x).width > max && x.length > 4) x = x.slice(0, -4) + '...'; return x; });
    };
    g.fillStyle = '#fff'; g.fillRect(0, 0, W, 4000);
    // Head
    const names = wrap(r.business, `600 58px ${serif}`, W - P * 2, 2), head = 300 + names.length * 70 + (r.businessPhone ? 48 : 0);
    g.fillStyle = G; g.fillRect(0, 0, W, head); g.fillStyle = GOLD; g.fillRect(0, head, W, 10);
    if (logo) { const s = 200, k = Math.min(s / logo.width, s / logo.height); g.drawImage(logo, W / 2 - logo.width * k / 2, 50, logo.width * k, logo.height * k); }
    let y = 318;
    names.forEach(n => { say(n, W / 2, y, `600 58px ${serif}`, '#fff', 'center'); y += 70; });
    if (r.businessPhone) say(localPhone(r.businessPhone), W / 2, y - 14, `500 32px ${sans}`, '#e6d3ad', 'center');
    y = head + 108;
    say(this.title(r), P, y, `600 58px ${serif}`, G); say(r.no, W - P, y, `700 44px ${sans}`, INK, 'right');
    y += 40;
    const rule = () => { g.fillStyle = '#e1e7e4'; g.fillRect(P, y, W - P * 2, 2); };
    const row = (k, v, bold) => {
      const f = `${bold ? 700 : 500} 36px ${sans}`, ls = wrap(v, f, 610);
      rule(); y += 58;
      say(k, P, y, `500 34px ${sans}`, QUIET);
      ls.forEach((l, i) => { if (i) y += 46; say(l, W - P, y, f, INK, 'right'); });
      y += 26;
    };
    this.rows(r).forEach(([k, v]) => row(k, v));
    (r.items || []).forEach(l => {
      rule(); y += 58;
      const f = `600 36px ${sans}`, ls = wrap(l.name, f, 620);
      say(money(l.amount), W - P, y, `700 36px ${sans}`, INK, 'right');
      ls.forEach((t, i) => { if (i) y += 46; say(t, P, y, f, INK); });
      y += 44; say(`${l.qty} x ${money(l.price)}`, P, y, `500 31px ${sans}`, QUIET); y += 22;
    });
    // The amount
    y += 26;
    const [label, amount] = this.sum(r), left = r.left ? 74 : 0;
    g.fillStyle = '#E9F3EE'; g.beginPath(); g.roundRect(P, y, W - P * 2, 128 + left, 26); g.fill();
    say(label, P + 36, y + 80, `700 38px ${sans}`, G); say(amount, W - P - 36, y + 84, `700 56px ${sans}`, G, 'right');
    if (r.left) { say('Left to pay', P + 36, y + 162, `500 36px ${sans}`, '#9B2438'); say(money(r.left), W - P - 36, y + 162, `700 40px ${sans}`, '#9B2438', 'right'); }
    y += 128 + left + 56;
    // The square code, the stamp and thanks
    const box = 250, q = r.check, cell = box / (q.size + 4);
    g.strokeStyle = GOLD; g.lineWidth = 3; g.strokeRect(P, y, box, box);
    g.save(); g.translate(P + cell * 2, y + cell * 2); g.scale(cell, cell); g.fillStyle = '#000'; g.fill(new Path2D(q.path)); g.restore();
    const tx = P + box + 42;
    say('Scan to check this receipt', tx, y + 42, `700 33px ${sans}`, INK);
    say(q.code, tx, y + 86, `500 29px ${sans}`, QUIET);
    const bad = r.cancelled || r.left, st = this.stamp(r);
    g.save(); g.translate(tx + 270, y + 182); g.rotate(-.06);
    g.font = `700 50px ${sans}`; const w = g.measureText(st).width + 64;
    g.strokeStyle = g.fillStyle = bad ? '#9B2438' : '#17783F'; g.lineWidth = 6; g.beginPath(); g.roundRect(-w / 2, -46, w, 92, 16); g.stroke();
    g.textAlign = 'center'; g.fillText(st, 0, 18); g.restore();
    y += box + 88;
    say('Thank you!', W / 2, y, `600 48px ${serif}`, G, 'center');
    y += 56; g.fillStyle = GOLD; g.fillRect(0, y, W, 14); y += 14;
    const out = document.createElement('canvas'); out.width = W; out.height = Math.round(y);
    out.getContext('2d').drawImage(cv, 0, 0);
    return out;
  },
  blob: (cv, type, q) => new Promise((done, fail) => cv.toBlob(b => b ? done(b) : fail(new Error('Could not make the picture.')), type, q)),
  // A PDF with one page that holds only the picture
  async pdf(cv, title) {
    const jpg = new Uint8Array(await (await this.blob(cv, 'image/jpeg', .93)).arrayBuffer()), enc = new TextEncoder(), w = 420, h = Math.round(w * cv.height / cv.width), parts = [], at = [];
    let n = 0;
    const put = x => { const b = typeof x === 'string' ? enc.encode(x) : x; parts.push(b); n += b.length; }, obj = (i, ...x) => { at[i] = n; put(`${i} 0 obj\n`); x.forEach(put); put('\nendobj\n'); };
    const draw = `q ${w} 0 0 ${h} 0 0 cm /P Do Q`;
    put('%PDF-1.4\n');
    obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
    obj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
    obj(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /P 4 0 R >> >> /Contents 5 0 R >>`);
    obj(4, `<< /Type /XObject /Subtype /Image /Width ${cv.width} /Height ${cv.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.length} >>\nstream\n`, jpg, '\nendstream');
    obj(5, `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`);
    obj(6, `<< /Title (${title.replace(/[^\w .-]/g, '')}) >>`);
    const x = n;
    put(`xref\n0 7\n0000000000 65535 f \n${at.slice(1).map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size 7 /Root 1 0 R /Info 6 0 R >>\nstartxref\n${x}\n%%EOF`);
    return new Blob(parts, { type: 'application/pdf' });
  },
  save(file) {
    const a = document.createElement('a'), u = URL.createObjectURL(file);
    a.href = u; a.download = file.name; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(u), 60000);
  },
  print(src, alt) {
    $('#poster')?.remove();
    document.body.insertAdjacentHTML('beforeend', `<div id="poster"><div class="poster-bar"><button type="button" class="btn btn-main" data-p="print">Print</button><button type="button" class="btn btn-line" data-p="close">Close</button></div><img class="receipt-print" src="${src}" alt="${esc(alt)}"></div>`);
    document.body.classList.add('postering');
    $('#poster').addEventListener('click', e => {
      const p = e.target.closest('[data-p]')?.dataset.p;
      if (p === 'print') window.print();
      if (p === 'close') { $('#poster').remove(); document.body.classList.remove('postering'); }
    });
  }
};

async function receiptSheet(id, url = '/api/receipts/') {
  let r, cv, pdf, png;
  const box = openSheet('Receipt', '<div class="loading">Making the receipt</div>');
  try {
    r = await api(url + encodeURIComponent(id));
    cv = await Receipt.draw(r);
    pdf = new File([await Receipt.pdf(cv, `Receipt ${r.no}`)], `Receipt-${r.no}.pdf`, { type: 'application/pdf' });
    png = new File([await Receipt.blob(cv, 'image/png')], `Receipt-${r.no}.png`, { type: 'image/png' });
  } catch (e) { box.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  if (!box.querySelector('.loading')) return; // another sheet was opened meanwhile
  const desk = user.role !== 'client' && (isDesk() || url !== '/api/receipts/'), phone = Alerts.apple || /android/i.test(navigator.userAgent), share = phone && navigator.canShare?.({ files: [pdf] }), src = cv.toDataURL('image/jpeg', .9);
  const words = `${Receipt.title(r)} ${r.no}. ${Receipt.rows(r).map(x => x.join(': ')).join('. ')}. ${(r.items || []).map(l => `${l.qty} x ${l.name}, ${money(l.amount)}`).join('. ')} ${Receipt.sum(r).join(': ')}. ${r.left ? `Left to pay: ${money(r.left)}` : Receipt.stamp(r)}`;
  $('#sheetTitle').textContent = Receipt.title(r) + ' ' + r.no;
  box.innerHTML = `<div class="receipt"><img src="${src}" width="${cv.width}" height="${cv.height}" alt="${esc(words)}"></div>
    <div class="row wrap">${share || (desk && r.whatsapp) ? `<button type="button" class="btn btn-main" data-r="send">${desk ? 'Send on WhatsApp' : 'Share the PDF'}</button>` : ''}<button type="button" class="btn ${share || (desk && r.whatsapp) ? 'btn-soft' : 'btn-main'}" data-r="pdf">Save PDF</button><button type="button" class="btn btn-line" data-r="png">Save picture</button><button type="button" class="btn btn-line" data-r="print">Print</button></div>
    <p class="quiet" id="rcHelp" aria-live="polite">${desk && !share && !r.whatsapp ? 'No phone number was given. Print it, or save the PDF.' : ''}</p>`;
  box.onclick = async e => {
    const a = e.target.closest('[data-r]')?.dataset.r;
    if (!a) return;
    if (a === 'pdf') { Receipt.save(pdf); toast('Saved in your downloads'); }
    if (a === 'png') { Receipt.save(png); toast('Saved in your downloads'); }
    if (a === 'print') Receipt.print(src, words);
    if (a === 'send' && share) navigator.share({ files: [pdf], title: `Receipt ${r.no}` }).catch(err => { if (err.name !== 'AbortError') { Receipt.save(pdf); toast('The PDF is saved. Attach it in WhatsApp.'); } });
    if (a === 'send' && !share) {
      // A computer can't put a file into WhatsApp by itself: the picture is copied, so one paste sends it
      let copied = false;
      try { await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]); copied = true; } catch {}
      Receipt.save(pdf);
      window.open(r.whatsapp, '_blank', 'noopener');
      $('#rcHelp').innerHTML = `The chat of ${esc(r.client || 'the buyer')} opens in WhatsApp.${copied ? ' <b>To send the picture:</b> click in the message box, press Ctrl+V, then Enter.' : ''} <b>To send the PDF:</b> drag <b>Receipt-${esc(r.no)}.pdf</b> from your downloads into the chat.`;
    }
  };
}
