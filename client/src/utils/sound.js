/** SFX lokal overlay. Semua kegagalan autoplay diabaikan agar tidak mengganggu tampilan. */

export const SOUND_FILES = Object.freeze({
  bid: '/sounds/bid.wav',
  extend: '/sounds/extend.wav',
  sold: '/sounds/sold.wav',
});

/**
 * Memutar SFX berdasarkan nama (`bid` | `extend` | `sold`).
 * Mengembalikan elemen Audio yang dibuat, atau null bila tidak tersedia/diblokir.
 */
export function playSound(name, { volume = 0.8 } = {}) {
  const src = SOUND_FILES[name];
  if (!src) return null;
  if (typeof Audio === 'undefined') return null;

  try {
    const audio = new Audio(src);
    audio.preload = 'auto';
    const safeVolume = Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 0.8;
    audio.volume = safeVolume;
    const result = audio.play();
    if (result && typeof result.catch === 'function') {
      result.catch(() => {});
    }
    return audio;
  } catch {
    return null;
  }
}
