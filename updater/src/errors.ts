/**
 * Fehlerklassen von ipamctl. `UpdaterError` trägt einen Code aus `UPDATER_ERROR_CODES` (HTTP-API)
 * und den passenden Exit-Code (`IPAMCTL_EXIT`) – CLI und API melden dieselbe Ursache gleich.
 */
import {
  IPAMCTL_EXIT,
  UPDATER_ERROR_STATUS,
  type IpamctlExitCode,
  type UpdaterErrorCode,
} from '@zorma-ipam/updater-contract';

const MANIFEST_CODES: readonly UpdaterErrorCode[] = [
  'invalid_manifest',
  'manifest_signature_invalid',
  'registry_not_allowed',
  'channel_mismatch',
  'version_not_newer',
  'upgrade_path_violation',
  'docker_version_too_old',
];

export function isManifestCode(code: string): code is UpdaterErrorCode {
  return (MANIFEST_CODES as readonly string[]).includes(code);
}

export function exitCodeFor(code: UpdaterErrorCode): IpamctlExitCode {
  if (isManifestCode(code)) return IPAMCTL_EXIT.MANIFEST_REJECTED;
  switch (code) {
    case 'busy':
      return IPAMCTL_EXIT.BUSY;
    case 'invalid_request':
    case 'not_found':
    case 'rollback_unavailable':
      return IPAMCTL_EXIT.USAGE;
    default:
      return IPAMCTL_EXIT.ERROR;
  }
}

export class UpdaterError extends Error {
  readonly code: UpdaterErrorCode;
  readonly jobId?: string;
  readonly exitCode: IpamctlExitCode;

  constructor(
    code: UpdaterErrorCode,
    message: string,
    options: { jobId?: string; exitCode?: IpamctlExitCode } = {},
  ) {
    super(message);
    this.name = 'UpdaterError';
    this.code = code;
    this.jobId = options.jobId;
    this.exitCode = options.exitCode ?? exitCodeFor(code);
  }

  get httpStatus(): number {
    return UPDATER_ERROR_STATUS[this.code];
  }
}

/** Preflight-Bedingung nicht erfüllt (Docker, Manager, Platte, DB …) – nichts verändert. */
export class PreflightError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PreflightError';
  }
}

/** Falscher Aufruf / Konfiguration. */
export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
