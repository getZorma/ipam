import { describe, expect, it } from 'vitest';
import de from '@/i18n/messages/de';
import en from '@/i18n/messages/en';
import { AUDIT_ACTIONS, AUDIT_ENTITY_TYPES } from '@/server/contracts/audit';
import { AUDIT_ACTOR_TYPES } from '@/server/contracts/enums';

function lookup(messages: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((node, key) => {
    if (node && typeof node === 'object') return (node as Record<string, unknown>)[key];
    return undefined;
  }, messages);
}

describe('Übersetzungen des Audit-Logs (audit.json)', () => {
  it.each([
    ['de', de.audit],
    ['en', en.audit],
  ])('%s: jede Aktion, jeder Objekt- und Akteurtyp ist übersetzt', (_locale, messages) => {
    for (const action of AUDIT_ACTIONS) {
      expect(lookup(messages, `actions.${action}`), action).toBeTypeOf('string');
    }
    for (const type of AUDIT_ENTITY_TYPES) {
      expect(lookup(messages, `entityTypes.${type}`), type).toBeTypeOf('string');
    }
    for (const type of AUDIT_ACTOR_TYPES) {
      expect(lookup(messages, `actorTypes.${type}`), type).toBeTypeOf('string');
    }
  });
});
