// Bài 3 · PDF Scroll Page Test (PDF.js)
const BASE = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/';
const PDF_URL = './PDF_Scroll_Test_1000_trang.pdf';
const SPEED = 10; // trang/giây khi tự cuộn

export function createPdfTest(stage) {
  const track = document.createElement('div');
  track.className = 'pdf-track';
  stage.appendChild(track);
  const live = new Map(); // chỉ số trang -> canvas
  let doc, loading, ratio, pageW, pageH, slot;
  let run = 0, busy = 0, count = 0, renderMs = 0, peakMem = 0, times = [];

  function clear() {
    run++;
    for (const c of live.values()) { c.width = c.height = 0; c.remove(); }
    live.clear();
    busy = 0;
    doc?.cleanup().catch(() => {});
  }

  async function render(i) {
    const id = run;
    const canvas = document.createElement('canvas');
    canvas.style.cssText = `top:${i * slot}px;width:${pageW}px;height:${pageH}px`;
    live.set(i, canvas);
    busy++;
    const t0 = performance.now();
    try {
      const page = await doc.getPage(i + 1);
      if (id !== run) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const viewport = page.getViewport({ scale: (pageW / page.getViewport({ scale: 1 }).width) * dpr });
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      track.appendChild(canvas);
      await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
      if (id !== run) return;
      count++;
      renderMs += performance.now() - t0;
      times.push(performance.now());
      page.cleanup();
    } catch (e) {
      console.warn(e);
    } finally {
      canvas.dataset.done = '1';
      if (id === run) busy--;
    }
  }

  return {
    get ready() { return !!doc; },

    // Tải trọn file trước khi đo, để tốc độ mạng không ảnh hưởng kết quả
    load() {
      loading ??= (async () => {
        const lib = await import(BASE + 'legacy/build/pdf.min.mjs');
        lib.GlobalWorkerOptions.workerSrc = BASE + 'legacy/build/pdf.worker.min.mjs';
        const res = await fetch(PDF_URL);
        if (!res.ok) throw new Error(`Không tải được ${PDF_URL} (HTTP ${res.status})`);
        const loaded = await lib.getDocument({
          data: await res.arrayBuffer(),
          standardFontDataUrl: BASE + 'standard_fonts/',
        }).promise;
        const v = (await loaded.getPage(1)).getViewport({ scale: 1 });
        ratio = v.height / v.width;
        doc = loaded;
      })().catch((e) => { loading = null; throw e; });
      return loading;
    },

    start() {
      clear();
      count = renderMs = peakMem = 0;
      times = [];
      pageW = Math.min(stage.clientWidth - 16, 800);
      pageH = pageW * ratio;
      slot = pageH + 8;
      track.style.height = `${doc.numPages * slot}px`;
    },

    // 3 chu kỳ 10s: cuộn xuống 5s, lên 5s, mỗi chu kỳ ở 1/3 tài liệu khác nhau
    update(t) {
      const cycle = Math.min(2, Math.floor(t / 10));
      const local = t - cycle * 10;
      const down = local < 5;
      stage.scrollTop = (cycle * Math.floor(doc.numPages / 3) + SPEED * (down ? local : 10 - local)) * slot;
      const first = Math.floor(stage.scrollTop / slot);
      const last = Math.floor((stage.scrollTop + stage.clientHeight) / slot);

      for (const [i, c] of live) {
        if ((i < first - 2 || i > last + 2) && c.dataset.done) {
          c.width = c.height = 0;
          c.remove();
          live.delete(i);
        }
      }

      const order = [];
      for (let i = first; i <= last; i++) order.push(i);
      if (!down) order.reverse();
      order.push(down ? last + 1 : first - 1);
      for (const i of order) {
        if (busy >= 2) break;
        if (i >= 0 && i < doc.numPages && !live.has(i)) render(i);
      }
      peakMem = Math.max(peakMem, performance.memory?.usedJSHeapSize || 0);
    },

    rate() {
      const since = performance.now() - 1000;
      return times.filter((x) => x > since).length;
    },

    stats(seconds) {
      return {
        pages: count,
        pagesPerSec: Number((count / seconds).toFixed(1)),
        renderMs: count ? Number((renderMs / count).toFixed(1)) : 0,
        memMB: peakMem ? Math.round(peakMem / 1048576) : null,
      };
    },

    stop: clear,
  };
}
