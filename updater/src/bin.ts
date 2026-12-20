#!/usr/bin/env node
/** Ausführbarer Einstieg von ipamctl (gebündelt nach dist/ipamctl.mjs). */
import { main } from './cli';

process.exitCode = await main(process.argv.slice(2));
// Offene Handles (z. B. Keep-Alive) nicht abwarten – Dauerdienste kehren erst beim Beenden zurück.
process.exit();
