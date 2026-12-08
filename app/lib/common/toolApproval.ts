import { isServerAgentTool } from '~/lib/common/agentLoop';
import { WORK_DIR } from '~/utils/constants';

export type ToolAccessMode = 'smart' | 'ask-for-all' | 'full-access';

export function isToolAccessMode(value: unknown): value is ToolAccessMode {
  return value === 'smart' || value === 'ask-for-all' || value === 'full-access';
}

const SMART_SAFE_TOOLS = new Set([
  'project_read_file',
  'project_list_paths',
  'project_search_content',
  'project_find_related_files',
  'project_get_process_output',
  'project_write_file',
  'project_replace_lines',
  'project_patch_file',
  'project_create_directory',
  'project_stop_process',
  'web_search',
]);

const RISKY_COMMAND_PATTERNS: RegExp[] = [
  /\bgit\s+push\b/i,
  /\b(?:npm|pnpm|yarn|bun)\s+publish\b/i,
  /\b(?:vercel|netlify)\b/i,
  /\b(?:wrangler|firebase)\s+deploy\b/i,

  // Recursive/force rm targeting /, /*, ~, $HOME, ., ./, or project root
  /\brm\s+(?:-[a-zA-Z]*[rf][a-zA-Z]*\s+|--(?:recursive|force)\s+)+(?:\/home\/project\/?(?:\s|$)|\/\*?(?:\s|$)|~\/?(?:\s|$)|\$HOME\/?(?:\s|$)|\.\/?(?:\s|$))/i,

  // curl uploading or sending request body payloads
  /\bcurl\b[^]*?(?:\s(?:-d|-T|-F)\b|--data(?:-[a-z-]+)?\b|--upload-file\b|--form\b|-X\s*['"]?(?:POST|PUT|PATCH|DELETE)\b|--request\s+['"]?(?:POST|PUT|PATCH|DELETE)\b)/i,

  // wget uploading or posting data
  /\bwget\b[^]*?(?:--post-data\b|--post-file\b|--method\s*=\s*(?:POST|PUT|PATCH|DELETE)\b)/i,

  // Reading .env files or dumping process environment variables
  /(?:^|[\s"'`=/.])\.env(?:\.[a-zA-Z0-9_-]+)?(?=$|[\s"'`);\]|&])/i,
  /\bprintenv\b/i,
  /^(?:sudo\s+)?env(?:\s|$)/i,
];

function getRecord(args: unknown): Record<string, unknown> | null {
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    return null;
  }

  return args as Record<string, unknown>;
}

function isRiskyDeletePath(args: unknown): boolean {
  const rawPath = getRecord(args)?.path;

  if (typeof rawPath !== 'string') {
    return true;
  }

  const normalized = rawPath.trim().replace(/\\/g, '/').replace(/\/+$/, '');

  if (!normalized || normalized === '/' || normalized === '.' || normalized === './') {
    return true;
  }

  if (/(?:^|\/)\.\.(?:$|\/)/.test(normalized)) {
    return true;
  }

  if (normalized === WORK_DIR) {
    return true;
  }

  if (normalized.startsWith('/')) {
    return !normalized.startsWith(`${WORK_DIR}/`);
  }

  return false;
}

function extractSubshellBodies(input: string): string[] {
  const extracted: string[] = [];

  for (let i = 0; i < input.length; i += 1) {
    if (input[i] === '$' && input[i + 1] === '(') {
      let depth = 1;
      let j = i + 2;

      while (j < input.length && depth > 0) {
        if (input[j] === '(') {
          depth += 1;
        } else if (input[j] === ')') {
          depth -= 1;
        }

        j += 1;
      }

      const inner = input.slice(i + 2, depth === 0 ? j - 1 : j).trim();

      if (inner) {
        extracted.push(inner);
      }
    } else if (input[i] === '`') {
      const end = input.indexOf('`', i + 1);

      if (end > i + 1) {
        const inner = input.slice(i + 1, end).trim();

        if (inner) {
          extracted.push(inner);
        }

        i = end;
      }
    }
  }

  return extracted;
}

function splitCommandParts(command: string): string[] {
  const queue = [command];
  const parts: string[] = [];
  const seen = new Set<string>();

  while (queue.length > 0) {
    const current = queue.shift()!;

    for (const subshell of extractSubshellBodies(current)) {
      if (!seen.has(subshell)) {
        seen.add(subshell);
        queue.push(subshell);
      }
    }

    for (const piece of current.split(/\s*(?:&&|\|\||[;|\r\n]+)\s*/)) {
      const trimmed = piece.trim();

      if (trimmed) {
        parts.push(trimmed);
      }
    }
  }

  return parts;
}

function isRiskyShellCommand(args: unknown): boolean {
  const command = getRecord(args)?.command;

  if (typeof command !== 'string' || !command.trim()) {
    return true;
  }

  const parts = splitCommandParts(command);

  return parts.some((part) => RISKY_COMMAND_PATTERNS.some((pattern) => pattern.test(part)));
}

export function requiresApproval(toolName: string, args: unknown, mode: ToolAccessMode): boolean {
  if (isServerAgentTool(toolName)) {
    return false;
  }

  if (mode === 'full-access') {
    return false;
  }

  if (mode === 'ask-for-all') {
    return true;
  }

  if (SMART_SAFE_TOOLS.has(toolName)) {
    return false;
  }

  if (toolName === 'project_delete_path') {
    return isRiskyDeletePath(args);
  }

  if (toolName === 'project_run_command') {
    return isRiskyShellCommand(args);
  }

  return true;
}
