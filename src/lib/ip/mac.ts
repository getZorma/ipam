/** MAC-Adressen: kanonische Form `aa:bb:cc:dd:ee:ff` (Spalte `ip_addresses.mac`, CHAR(17)). */

const MAC_PATTERNS = [
  /^([0-9a-f]{2})[:-]([0-9a-f]{2})[:-]([0-9a-f]{2})[:-]([0-9a-f]{2})[:-]([0-9a-f]{2})[:-]([0-9a-f]{2})$/i,
  /^([0-9a-f]{2})([0-9a-f]{2})\.([0-9a-f]{2})([0-9a-f]{2})\.([0-9a-f]{2})([0-9a-f]{2})$/i,
  /^([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i,
];

/** Akzeptiert `aa:bb:…`, `aa-bb-…`, `aabb.ccdd.eeff` und `aabbccddeeff`; sonst `null`. */
export function normalizeMac(text: string): string | null {
  const input = text.trim();
  for (const pattern of MAC_PATTERNS) {
    const match = pattern.exec(input);
    if (match) return match.slice(1, 7).join(':').toLowerCase();
  }
  return null;
}

export function isValidMac(text: string): boolean {
  return normalizeMac(text) !== null;
}
