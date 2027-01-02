import { CameraOff, SwitchCamera } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { t as tr } from '../lib/i18n';
import { Button } from './ui';

type Finder = (canvas: HTMLCanvasElement) => Promise<string | null>;
interface Detector {
  detect: (source: HTMLCanvasElement) => Promise<{ rawValue: string }[]>;
}
/** The browser's own reader where there is one (Android), else a small library (iPhone, computers). */
async function finder(): Promise<Finder> {
  const Native = (window as { BarcodeDetector?: { new (o: { formats: string[] }): Detector; getSupportedFormats: () => Promise<string[]> } }).BarcodeDetector;
  if (Native && (await Native.getSupportedFormats().catch(() => [] as string[])).includes('qr_code')) {
    const d = new Native({ formats: ['qr_code'] });
    return async (c) => (await d.detect(c))[0]?.rawValue ?? null;
  }
  const { default: jsQR } = await import('jsqr');
  return async (c) => {
    const { data, width, height } = c.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, c.width, c.height);
    return jsQR(data, width, height, { inversionAttempts: 'dontInvert' })?.data ?? null;
  };
}

/** Live camera that reports every QR code it sees. The same code is reported again only after it was away for a moment. */
export function CodeScanner({ onCode }: { onCode: (code: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const report = useRef(onCode);
  const [back, setBack] = useState(true);
  const [problem, setProblem] = useState('');
  useEffect(() => {
    report.current = onCode;
  });
  useEffect(() => {
    let over = false;
    let stream: MediaStream | null = null;
    let timer = 0;
    const last = { code: '', at: 0 };
    const canvas = document.createElement('canvas');
    async function run() {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('none');
      const [find, s] = await Promise.all([finder(), navigator.mediaDevices.getUserMedia({ video: { facingMode: back ? 'environment' : 'user', width: { ideal: 1280 } } })]);
      stream = s;
      if (over) return s.getTracks().forEach((t) => t.stop());
      const v = video.current!;
      v.srcObject = s;
      await v.play();
      const look = async () => {
        if (over) return;
        if (v.videoWidth) {
          const scale = Math.min(1, 800 / v.videoWidth);
          canvas.width = Math.round(v.videoWidth * scale);
          canvas.height = Math.round(v.videoHeight * scale);
          canvas.getContext('2d', { willReadFrequently: true })!.drawImage(v, 0, 0, canvas.width, canvas.height);
          const code = await find(canvas).catch(() => null);
          const now = Date.now();
          if (code && !over) {
            if (code !== last.code || now - last.at > 3000) report.current(code);
            Object.assign(last, { code, at: now });
          }
        }
        timer = window.setTimeout(() => void look(), 180);
      };
      void look();
    }
    setProblem('');
    run().catch((err: Error) => {
      if (!over) setProblem(err.name === 'NotAllowedError' ? tr('The camera is not allowed. Allow it in the browser settings of this page, or type the number.') : tr('No camera was found. Type the number, or use a phone.'));
    });
    return () => {
      over = true;
      clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [back]);
  return (
    <div className="relative overflow-hidden rounded-2xl bg-black">
      <video ref={video} muted playsInline className="aspect-square w-full object-cover sm:aspect-[4/3]" aria-label={tr('Camera')} />
      {problem ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center text-sm text-white">
          <CameraOff className="size-8" aria-hidden />
          <p>{problem}</p>
        </div>
      ) : (
        <div className="pointer-events-none absolute inset-0 grid place-items-center" aria-hidden>
          <span className="size-3/5 max-h-64 max-w-64 rounded-3xl border-4 border-white/80 shadow-[0_0_0_100vmax_rgb(0_0_0/0.25)]" />
        </div>
      )}
      <Button variant="secondary" className="absolute right-3 bottom-3" onClick={() => setBack(!back)} aria-label={tr('Other camera')}>
        <SwitchCamera className="size-4" />
      </Button>
    </div>
  );
}
