/**
 * Kanal-Index und Release-Assets laden (Plan B §3.3). Die App ist hier nur Bote: Sie lädt
 * Manifest und Signatur herunter und reicht sie unverändert an den Updater durch, der selbst
 * verifiziert. Trotzdem werden nur Downloads vom festen Host zugelassen
 * (`UPDATE_MANIFEST_BASE_URL`) – keine nutzerdefinierten oder aus Daten abgeleiteten Ziele.
 */
import 'server-only';
import {
  type ChannelIndex,
  type ChannelRelease,
  type ReleaseManifest,
  channelIndexSchema,
  releaseManifestSchema,
} from '@zorma-ipam/updater-contract';
import { getEnv, isProduction } from '../config/env';
import { UpstreamUnavailableError } from '../errors';

const MAX_BYTES = 1024 * 1024;
const TIMEOUT_MS = 10_000;

/** `<Basis>/download/channels/<kanal>.json` – Release „channels“ des Projekts (B9 pflegt es). */
export function channelIndexUrl(baseUrl: string, channel: 'stable' | 'beta'): string {
  return `${baseUrl.replace(/\/+$/, '')}/download/channels/${channel}.json`;
}

const isLoopback = (host: string) =>
  host === 'localhost' || host === '127.0.0.1' || host === '[::1]';

/** Nur https (außerhalb der Produktion zusätzlich Loopback für Tests) und nur der feste Host. */
export function assertAllowedAssetUrl(url: string, baseUrl: string): URL {
  const target = new URL(url);
  const base = new URL(baseUrl);
  const secure = target.protocol === 'https:';
  const devLoopback = !isProduction() && target.protocol === 'http:' && isLoopback(target.hostname);
  if (!(secure || devLoopback) || target.host !== base.host) {
    throw new UpstreamUnavailableError({ detail: 'Download-URL nicht erlaubt' });
  }
  return target;
}

async function download(url: URL): Promise<string> {
  let response: Response;
  try {
    response = await fetch(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { accept: 'application/json, text/plain' },
    });
  } catch (cause) {
    throw new UpstreamUnavailableError({ detail: 'Release-Server nicht erreichbar', cause });
  }
  // Weiterleitungen (GitHub → CDN) sind üblich; auf unverschlüsselte Ziele fallen wir nicht zurück.
  const finalUrl = new URL(response.url || url.href);
  if (finalUrl.protocol !== 'https:' && !(isLoopback(finalUrl.hostname) && !isProduction())) {
    throw new UpstreamUnavailableError({ detail: 'Release-Server leitete unsicher weiter' });
  }
  if (!response.ok) {
    throw new UpstreamUnavailableError({
      detail: `Release-Server antwortete mit ${response.status}`,
    });
  }
  const text = await response.text();
  if (Buffer.byteLength(text) > MAX_BYTES) {
    throw new UpstreamUnavailableError({ detail: 'Release-Datei zu groß' });
  }
  return text;
}

export async function fetchChannelIndex(): Promise<ChannelIndex> {
  const env = getEnv();
  const url = assertAllowedAssetUrl(
    channelIndexUrl(env.UPDATE_MANIFEST_BASE_URL, env.UPDATE_CHANNEL),
    env.UPDATE_MANIFEST_BASE_URL,
  );
  const parsed = channelIndexSchema.safeParse(JSON.parse(await download(url)));
  if (!parsed.success || parsed.data.channel !== env.UPDATE_CHANNEL) {
    throw new UpstreamUnavailableError({ detail: 'Kanal-Index ist ungültig' });
  }
  return parsed.data;
}

export interface ReleaseAssets {
  /** Unveränderter Text von `release.json` – exakt die signierten Bytes. */
  manifestRaw: string;
  /** Inhalt von `release.json.sig` (Base64). */
  signature: string;
  /** Nur zur Anzeige (Changelog, Kennzeichen) – maßgeblich ist die Prüfung im Updater. */
  manifest: ReleaseManifest;
}

export async function fetchReleaseAssets(release: ChannelRelease): Promise<ReleaseAssets> {
  const base = getEnv().UPDATE_MANIFEST_BASE_URL;
  const [manifestRaw, signature] = await Promise.all([
    download(assertAllowedAssetUrl(release.manifestUrl, base)),
    download(assertAllowedAssetUrl(release.signatureUrl, base)),
  ]);
  const manifest = releaseManifestSchema.safeParse(JSON.parse(manifestRaw));
  if (!manifest.success) {
    throw new UpstreamUnavailableError({ detail: 'Release-Manifest ist ungültig' });
  }
  return { manifestRaw, signature: signature.trim(), manifest: manifest.data };
}
