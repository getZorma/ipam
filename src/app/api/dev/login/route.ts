// DEV-ATTRAPPE aus AP-00 – entfällt mit AP-B1 (zusammen mit src/server/auth/dev-auth.ts).
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { DEV_ACTOR_COOKIE, isDevAuthEnabled, parseDevActorSpec } from '@/server/auth/dev-auth';
import { safeReturnTo } from '@/server/auth/csrf';
import { NotFoundError, ValidationError } from '@/server/errors';
import { publicApi } from '@/server/http/wrappers';

export const dynamic = 'force-dynamic';

/** `GET /api/dev/login?as=<spec>&to=<pfad>` setzt den Dev-Akteur; `as=none` meldet ab. */
export const GET = publicApi(
  { query: z.object({ as: z.string().min(1).max(200), to: z.string().max(500).optional() }) },
  async ({ query, request }) => {
    if (!isDevAuthEnabled()) throw new NotFoundError();
    if (query.as === 'none') {
      const response = NextResponse.redirect(new URL('/login', request.url));
      response.cookies.delete(DEV_ACTOR_COOKIE);
      return response;
    }
    let userType: 'staff' | 'customer';
    try {
      userType = parseDevActorSpec(query.as).userType;
    } catch (error) {
      throw new ValidationError([
        { path: 'as', code: 'invalid_dev_actor', message: (error as Error).message },
      ]);
    }
    const target = safeReturnTo(query.to, userType === 'staff' ? '/' : '/portal');
    const response = NextResponse.redirect(new URL(target, request.url));
    response.cookies.set(DEV_ACTOR_COOKIE, query.as, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
    });
    return response;
  },
);
