import { z } from 'zod';
import { createCustomerInputSchema, customerListQuerySchema } from '@/server/contracts';
import { created, withApi } from '@/server/http';
import { customerService } from '@/server/services/customer';

// `z.coerce.boolean()` würde `?includeDeleted=false` als `true` lesen.
const querySchema = customerListQuerySchema.extend({ includeDeleted: z.stringbool().optional() });

/** Kunden auflisten (Kundenakteure sehen nur den eigenen Mandanten) */
export const GET = withApi(
  { permission: 'customer.read', query: querySchema },
  ({ actor, query }) => customerService.list(actor, query),
);

/** Kunde anlegen */
export const POST = withApi(
  { permission: 'customer.write', audience: 'staff', body: createCustomerInputSchema },
  async ({ actor, body }) => {
    const customer = await customerService.create(actor, body);
    return created(customer, `/api/v1/customers/${customer.id}`);
  },
);
