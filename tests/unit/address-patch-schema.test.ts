import { expect, test } from 'vitest';
import {
  updateAddressStaffInputSchema,
  updateAddressCustomerInputSchema,
  bulkAddressStaffInputSchema,
} from '@/server/contracts/addresses';
test('patch ohne status behält status undefined', () => {
  expect(updateAddressStaffInputSchema.parse({ version: 1 }).status).toBeUndefined();
  expect(updateAddressCustomerInputSchema.parse({ version: 1 }).status).toBeUndefined();
  const b = bulkAddressStaffInputSchema.parse({ action: 'update', ids: [1], patch: {} });
  expect(b.action === 'update' && b.patch.status).toBeUndefined();
});
