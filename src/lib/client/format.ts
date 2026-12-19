/**
 * Formatierungshilfen für Mengen und Prozentwerte in der Oberfläche.
 * Adressmengen können 2^53 überschreiten (IPv6) und kommen deshalb als Dezimal-String (`BigCount`).
 */

/** Dezimal-String mit Tausendertrennung; Eingaben außerhalb von `Number` bleiben exakt (bigint). */
export function formatCount(value: string | number | bigint, locale = 'de'): string {
  const big = typeof value === 'bigint' ? value : BigInt(value);
  return new Intl.NumberFormat(locale).format(big);
}

/**
 * Kompakte Schreibweise sehr großer Adressmengen als Zweierpotenz, z. B. `2^64`, wenn die Zahl
 * exakt eine Zweierpotenz ab 2^20 ist; sonst getrennte Dezimalzahl.
 */
export function formatAddressCount(value: string | bigint, locale = 'de'): string {
  const big = typeof value === 'bigint' ? value : BigInt(value);
  if (big >= 1n << 20n && (big & (big - 1n)) === 0n) {
    return `2^${big.toString(2).length - 1}`;
  }
  return formatCount(big, locale);
}

/** Prozentwert (0–100) mit höchstens einer Nachkommastelle, in der Schreibweise der Sprache. */
export function formatPercent(value: number, locale = 'de'): string {
  return new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 }).format(
    value / 100,
  );
}
