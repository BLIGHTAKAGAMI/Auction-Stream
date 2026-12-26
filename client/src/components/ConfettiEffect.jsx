import { useMemo } from 'react';

const CONFETTI_COLORS = Object.freeze([
  '#ffd166',
  '#f4b740',
  '#fb7185',
  '#38bdf8',
  '#a78bfa',
  '#34d399',
  '#f97316',
  '#fef3c7',
]);

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Membuat potongan confetti deterministik agar animasi dapat diuji & diulang konsisten. */
export function createConfettiPieces(count = 90, seed = 1) {
  const total = Math.max(0, Math.min(240, Math.floor(Number(count) || 0)));
  const random = mulberry32(Number.isFinite(Number(seed)) ? Number(seed) + 1337 : 1337);
  const pieces = [];

  for (let index = 0; index < total; index += 1) {
    const color = CONFETTI_COLORS[Math.floor(random() * CONFETTI_COLORS.length)];
    const shapeRoll = random();
    pieces.push({
      id: index,
      left: Number((random() * 100).toFixed(2)),
      delay: Number((random() * 0.9).toFixed(2)),
      duration: Number((2.8 + random() * 2.2).toFixed(2)),
      drift: Number(((random() - 0.5) * 280).toFixed(1)),
      rotate: Math.round(540 + random() * 1080),
      size: Number((7 + random() * 9).toFixed(1)),
      color,
      shape: shapeRoll < 0.32 ? 'round' : shapeRoll < 0.82 ? 'rect' : 'strip',
      opacity: Number((0.75 + random() * 0.25).toFixed(2)),
    });
  }

  return pieces;
}

/**
 * Efek confetti layar penuh. Remount komponen (ganti `key`) untuk memutar ulang
 * perayaan, misalnya saat pemenang fallback diumumkan ulang.
 */
export default function ConfettiEffect({
  active = true,
  count = 90,
  seed = 1,
  className = '',
}) {
  const pieces = useMemo(() => createConfettiPieces(count, seed), [count, seed]);

  if (!active) return null;

  return (
    <div
      className={`confetti-layer pointer-events-none fixed inset-0 z-50 overflow-hidden ${className}`}
      aria-hidden="true"
      data-testid="confetti-layer"
    >
      {pieces.map((piece) => (
        <span
          key={piece.id}
          className="confetti-piece"
          style={{
            left: `${piece.left}%`,
            width: `${piece.size}px`,
            height: piece.shape === 'strip' ? `${piece.size * 2.6}px` : `${piece.size}px`,
            backgroundColor: piece.color,
            borderRadius: piece.shape === 'round' ? '9999px' : '2px',
            opacity: piece.opacity,
            '--confetti-delay': `${piece.delay}s`,
            '--confetti-duration': `${piece.duration}s`,
            '--confetti-drift': `${piece.drift}px`,
            '--confetti-rotate': `${piece.rotate}deg`,
          }}
        />
      ))}
    </div>
  );
}
