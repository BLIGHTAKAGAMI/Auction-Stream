import { useEffect, useState } from 'react';
import { useSettings } from '../context/SettingsContext';
import { resolveMediaUrl } from '../config/server';
import { DEFAULT_CURRENCY } from '../utils/constants';
import { formatNumberWithSeparator } from '../utils/format';

function isFiniteNumeric(value) {
  if (value === null || value === undefined || value === '') return false;
  const num = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(num);
}

/**
 * Merender nominal dengan konfigurasi mata uang aktif (text, emoji, atau image logo).
 * Jika logo gambar gagal dimuat atau URL tidak aman, jatuh kembali ke simbol teks `¤`.
 */
export default function CurrencyAmount({
  amount,
  currency,
  className = '',
  iconClassName = '',
  fallback = '—',
}) {
  const settings = useSettings();
  const activeCurrency = currency ?? settings?.currency ?? DEFAULT_CURRENCY;
  const type = activeCurrency.type ?? DEFAULT_CURRENCY.type;
  const rawValue =
    typeof activeCurrency.value === 'string' && activeCurrency.value.trim() !== ''
      ? activeCurrency.value.trim()
      : DEFAULT_CURRENCY.value;
  const position = activeCurrency.position === 'suffix' ? 'suffix' : 'prefix';
  const thousandSeparator =
    activeCurrency.thousandSeparator ?? DEFAULT_CURRENCY.thousandSeparator;

  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [rawValue, type]);

  if (!isFiniteNumeric(amount)) {
    return <span className={className}>{fallback}</span>;
  }

  const numeric = Math.round(typeof amount === 'number' ? amount : Number(amount));
  const sign = numeric < 0 ? '-' : '';
  const formattedAbs = formatNumberWithSeparator(Math.abs(numeric), thousandSeparator);

  const isImage = type === 'image';
  const safeImageUrl = isImage ? resolveMediaUrl(rawValue) : '';
  const showImage = isImage && safeImageUrl !== '' && !imgFailed;

  if (showImage) {
    const imgClasses =
      iconClassName || 'inline-block h-[1em] w-[1em] shrink-0 object-contain align-middle';
    const imgElement = (
      <img
        src={safeImageUrl}
        alt=""
        className={imgClasses}
        onError={() => setImgFailed(true)}
      />
    );

    return (
      <span className={`inline-flex items-center gap-1 ${className}`.trim()}>
        {sign}
        {position === 'prefix' ? (
          <>
            {imgElement} {formattedAbs}
          </>
        ) : (
          <>
            {formattedAbs} {imgElement}
          </>
        )}
      </span>
    );
  }

  const symbol = isImage ? '¤' : rawValue;
  const text =
    position === 'suffix'
      ? `${sign}${formattedAbs} ${symbol}`
      : `${sign}${symbol} ${formattedAbs}`;

  return <span className={className}>{text}</span>;
}
