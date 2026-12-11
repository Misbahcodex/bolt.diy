import { createRequestHandler, RouterContextProvider, type ServerBuild } from 'react-router';
import { createServiceRoleSupabaseClient } from '~/lib/.server/supabase/admin';
import { getTrustedClientIP } from '~/lib/security';

declare global {
  interface CloudflareEnvironment extends Env {}
}

/*
 * The virtual module resolves to the generated server build; the cast bridges the
 * ambient declaration in `types/` to the `ServerBuild` shape the handler expects.
 */
const requestHandler = createRequestHandler(
  () => import('virtual:react-router/server-build') as unknown as Promise<ServerBuild>,
  import.meta.env.MODE,
);

export async function handleScheduledMaintenance(
  controller: ScheduledController,
  env: Env,
  _ctx: ExecutionContext,
): Promise<void> {
  try {
    const supabase = createServiceRoleSupabaseClient({ cloudflare: { env } });
    const { data, error } = await supabase.rpc('sweep_all_maintenance');

    if (error) {
      console.error('[scheduled.maintenance] sweep_all_maintenance failed:', {
        cron: controller.cron,
        error: error.message,
      });
      return;
    }

    console.info('[scheduled.maintenance] sweep_all_maintenance completed:', {
      cron: controller.cron,
      result: data,
    });
  } catch (error) {
    console.error('[scheduled.maintenance] sweep_all_maintenance threw unexpectedly:', {
      cron: controller.cron,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

export default {
  async fetch(request, env, ctx) {
    const context = new RouterContextProvider() as RouterContextProvider & {
      clientAddress?: string;
      cloudflare: { env: Env; ctx: ExecutionContext };
    };

    context.cloudflare = { env, ctx };

    const clientIp = getTrustedClientIP(request, context);

    if (clientIp) {
      context.clientAddress = clientIp;
    }

    return requestHandler(request, context);
  },

  async scheduled(controller, env, ctx) {
    const maintenancePromise = handleScheduledMaintenance(controller, env, ctx);
    ctx?.waitUntil?.(maintenancePromise);
    await maintenancePromise;
  },
} satisfies ExportedHandler<CloudflareEnvironment>;
