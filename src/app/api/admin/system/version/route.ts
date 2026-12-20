import { withApi } from '@/server/http';
import { updateService } from '@/server/services/update';

/** Installierte Version, Kanal */
export const GET = withApi(
  { permission: 'system.update', audience: 'staff', allowToken: false },
  async ({ actor }) => {
    const overview = await updateService.overview(actor);
    return {
      installedVersion: overview.installedVersion,
      channel: overview.channel,
      updaterReachable: overview.updaterReachable,
      busy: overview.busy,
    };
  },
);
