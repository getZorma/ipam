/**
 * Version des Updater-Images. Beim Bündeln setzt build.mjs `__IPAM_UPDATER_VERSION__`
 * (Build-Argument der Release-Pipeline); sonst gilt die Paketversion.
 */
declare const __IPAM_UPDATER_VERSION__: string | undefined;

export const UPDATER_VERSION: string =
  typeof __IPAM_UPDATER_VERSION__ === 'string' ? __IPAM_UPDATER_VERSION__ : '0.1.0';
