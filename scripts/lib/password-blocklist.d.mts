/** Typen zu `password-blocklist.mjs` (das Skript läuft ohne Build im App-Image). */
export declare const PASSWORD_BLOCKLIST_RELATIVE_PATH: string;
export declare const MIN_STEM_LENGTH: number;
export declare const MAX_DECORATION_LENGTH: number;
export declare function defaultPasswordBlocklistPath(): string;
export declare function loadPasswordBlocklist(file?: string): ReadonlySet<string>;
export declare function isCommonPassword(password: string, list: ReadonlySet<string>): boolean;
