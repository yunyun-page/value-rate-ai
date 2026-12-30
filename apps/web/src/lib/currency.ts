export type CurrencyCode = 'USD' | 'KRW';

export const DEFAULT_KRW_RATE = 1450;

export function getActiveCurrency(): CurrencyCode {
  if (typeof window === 'undefined') return 'USD';
  try {
    const param = new URLSearchParams(window.location.search).get('currency')?.toUpperCase();
    if (param === 'KRW' || param === 'USD') return param;
    const stored = window.localStorage.getItem('valuerate-currency')?.toUpperCase();
    if (stored === 'KRW' || stored === 'USD') return stored;
  } catch {
    /* ignore storage errors */
  }
  return 'USD';
}

export function getActiveFxRate(): number {
  if (typeof window === 'undefined') return DEFAULT_KRW_RATE;
  const globalRate = (window as unknown as { __VALUERATE_KRW_RATE__?: number }).__VALUERATE_KRW_RATE__;
  return typeof globalRate === 'number' && globalRate > 0 ? globalRate : DEFAULT_KRW_RATE;
}

export function formatMoney(
  usd: number | null | undefined,
  currency: CurrencyCode = 'USD',
  options: { decimals?: number; krwRate?: number } = {}
): string {
  if (usd == null || !Number.isFinite(usd)) return '미공개';
  if (currency === 'KRW') {
    const rate = options.krwRate ?? getActiveFxRate();
    const krw = usd * rate;
    if (Math.abs(krw) < 100 && Math.abs(krw) > 0) {
      return `₩${krw.toFixed(1)}`;
    }
    return `₩${Math.round(krw).toLocaleString('ko-KR')}`;
  }
  const decimals = options.decimals ?? 2;
  if (Math.abs(usd) < 0.01 && usd !== 0) {
    return `$${usd.toFixed(4)}`;
  }
  return `$${usd.toFixed(decimals)}`;
}

export function emitCurrencyChange(next: CurrencyCode): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem('valuerate-currency', next);
    const url = new URL(window.location.href);
    if (next === 'USD') url.searchParams.delete('currency');
    else url.searchParams.set('currency', next);
    window.history.replaceState({}, '', url.toString());
  } catch {
    /* no-op */
  }
  window.dispatchEvent(new CustomEvent('valuerate:currency-change', { detail: next }));
}
