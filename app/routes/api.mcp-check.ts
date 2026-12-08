import { withAuthenticatedApi } from '~/lib/.server/auth/guard';
import { MCPService } from '~/lib/services/mcpService';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('api.mcp-check');

async function mcpCheckLoader() {
  try {
    const mcpService = MCPService.getInstance();
    const serverTools = await mcpService.checkServersAvailabilities();

    return Response.json(serverTools);
  } catch (error) {
    logger.error('Error checking MCP servers:', error);
    return Response.json({ error: 'Failed to check MCP servers' }, { status: 500 });
  }
}

export const loader = withAuthenticatedApi(mcpCheckLoader, {
  allowedMethods: ['GET'],
  rateLimit: false,
});
