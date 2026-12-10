import type { ActionFunctionArgs } from 'react-router';
import { isManagedAiMode } from '~/lib/.server/ai-gateway';
import { readJsonBody } from '~/lib/.server/api/read-body';
import { withAuthenticatedApi } from '~/lib/.server/auth/guard';
import { mcpConfigSchema, MCPService, type MCPConfig } from '~/lib/services/mcpService';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('api.mcp-update-config');
const MAX_MCP_CONFIG_BODY_BYTES = 64 * 1024;

async function mcpUpdateConfigAction({ request, context }: ActionFunctionArgs) {
  const cloudflareEnv = (context as unknown as { cloudflare?: { env?: Record<string, string | undefined> } })
    ?.cloudflare?.env;

  if (isManagedAiMode(cloudflareEnv)) {
    return Response.json({ error: 'Not found' }, { status: 404 });
  }

  try {
    const rawBody = await readJsonBody<MCPConfig>(request, { maxBytes: MAX_MCP_CONFIG_BODY_BYTES });
    const parsed = mcpConfigSchema.safeParse(rawBody);

    if (!parsed.success) {
      return Response.json({ error: 'Invalid MCP servers configuration' }, { status: 400 });
    }

    const mcpService = MCPService.getInstance();
    const serverTools = await mcpService.updateConfig(parsed.data);

    return Response.json(serverTools);
  } catch (error) {
    if (error instanceof Response) {
      return error;
    }

    logger.error('Error updating MCP config:', error);

    return Response.json({ error: 'Failed to update MCP config' }, { status: 500 });
  }
}

export const action = withAuthenticatedApi(mcpUpdateConfigAction, {
  allowedMethods: ['POST'],
});
