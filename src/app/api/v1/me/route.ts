import { withApi } from '@/server/http';
import { userService } from '@/server/services/user';

/** Akteur, Rollen, Fähigkeiten */
export const GET = withApi({ permission: null }, ({ actor }) => userService.me(actor));
