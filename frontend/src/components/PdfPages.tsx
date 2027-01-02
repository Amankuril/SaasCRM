import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { useEffect, useRef, useState, type ReactNode } from 'react';

/** Loaded only when a PDF is really shown: phones in a test should not wait for it otherwise. */
let library: Promise<typeof import('pdfjs-dist')> | undefined;
function pdfjs() {
  library ??= (async () => {
    // The "legacy" build also runs on older phones.
    const [lib, { default: PdfWorker }] = await Promise.all([import('pdfjs-dist/legacy/build/pdf.mjs') as Promise<typeof import('pdfjs-dist')>, import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?worker')]);
    lib.GlobalWorkerOptions.workerPort = new PdfWorker();
    return lib;
  })();
  library.catch(() => (library = undefined));
  return library;
}

/** The pages of a PDF, one under the other, without leaving the page. Each is drawn when it comes into view. */
export function PdfPages({ blob, loading, failed }: { blob: Blob; loading?: ReactNode; failed: ReactNode }) {
  const [pages, setPages] = useState<PDFPageProxy[] | null>(null);
  const [broken, setBroken] = useState(false);
  useEffect(() => {
    let over = false;
    let doc: PDFDocumentProxy | undefined;
    void (async () => {
      const lib = await pdfjs();
      doc = await lib.getDocument({ data: await blob.arrayBuffer() }).promise;
      const list = await Promise.all(Array.from({ length: Math.min(doc.numPages, 100) }, (_, i) => doc!.getPage(i + 1)));
      if (over) void doc.destroy();
      else setPages(list);
    })().catch(() => !over && setBroken(true));
    return () => {
      over = true;
      void doc?.destroy();
    };
  }, [blob]);
  if (broken) return <>{failed}</>;
  if (!pages) return <>{loading}</>;
  return (
    <div className="space-y-2">
      {pages.map((p) => (
        <Page key={p.pageNumber} page={p} />
      ))}
    </div>
  );
}

function Page({ page }: { page: PDFPageProxy }) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const size = page.getViewport({ scale: 1 });
  useEffect(() => {
    const el = box.current!;
    let drawn = 0;
    let task: ReturnType<PDFPageProxy['render']> | undefined;
    const draw = () => {
      const width = el.clientWidth;
      // Drawn again only when it got clearly wider, for example after turning the phone.
      if (!width || width <= drawn * 1.1) return;
      drawn = width;
      const c = canvas.current!;
      const viewport = page.getViewport({ scale: (width * Math.min(2, window.devicePixelRatio || 1)) / size.width });
      task?.cancel();
      c.width = Math.round(viewport.width);
      c.height = Math.round(viewport.height);
      task = page.render({ canvasContext: c.getContext('2d')!, viewport });
      task.promise.catch(() => undefined);
    };
    let near = false;
    const seen = new IntersectionObserver(([e]) => ((near = !!e?.isIntersecting), near && draw()), { rootMargin: '600px' });
    const wider = new ResizeObserver(() => near && draw());
    seen.observe(el);
    wider.observe(el);
    return () => {
      seen.disconnect();
      wider.disconnect();
      task?.cancel();
    };
  }, [page, size.width]);
  return (
    <div ref={box} className="overflow-hidden rounded-lg border border-slate-200 bg-white" style={{ aspectRatio: `${size.width} / ${size.height}` }}>
      <canvas ref={canvas} className="size-full" />
    </div>
  );
}
