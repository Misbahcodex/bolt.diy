import { InvalidToolInputError, type ToolCallRepairFunction, type ToolSet } from 'ai';
import { projectToolDefinitions } from '~/lib/runtime/projectMcp.shared';

const patchInputSchema = projectToolDefinitions.project_patch_file.inputSchema;
const writeInputSchema = projectToolDefinitions.project_write_file.inputSchema;
const replaceLinesInputSchema = projectToolDefinitions.project_replace_lines.inputSchema;

function parseInput(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

function stripJsonCodeFence(raw: string): string {
  const trimmed = raw.trim();
  const fenceMatch = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);

  if (fenceMatch) {
    return fenceMatch[1].trim();
  }

  // Strip a dangling leading fence only if the opening object follows it cleanly.
  if (trimmed.startsWith('```')) {
    return trimmed.replace(/^```(?:json)?\s*/i, '').trim();
  }

  return trimmed;
}

interface JsonScanState {
  balancedPrefix: string | null;
  inString: boolean;
  openBraces: number;
  openBrackets: number;
  endedAbruptly: boolean;
}

function scanJsonObjectState(raw: string): JsonScanState {
  const start = raw.indexOf('{');

  if (start === -1) {
    return {
      balancedPrefix: null,
      inString: false,
      openBraces: 0,
      openBrackets: 0,
      endedAbruptly: false,
    };
  }

  const stack: Array<'{' | '['> = [];

  let inString = false;
  let escaped = false;

  for (let i = start; i < raw.length; i++) {
    const ch = raw[i];

    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }

      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '{' || ch === '[') {
      stack.push(ch);
    } else if (ch === '}' || ch === ']') {
      const expected = ch === '}' ? '{' : '[';

      if (stack.length > 0 && stack[stack.length - 1] === expected) {
        stack.pop();

        if (stack.length === 0) {
          return {
            balancedPrefix: raw.slice(start, i + 1),
            inString: false,
            openBraces: 0,
            openBrackets: 0,
            endedAbruptly: false,
          };
        }
      }
    }
  }

  const openBraces = stack.filter((s) => s === '{').length;
  const openBrackets = stack.filter((s) => s === '[').length;
  const tail = raw.trimEnd();

  const endedAbruptly = inString || (stack.length > 0 && /[:[,\\]$/.test(tail));

  return {
    balancedPrefix: null,
    inString,
    openBraces,
    openBrackets,
    endedAbruptly,
  };
}

/** Detect whether malformed tool input was cut off mid-generation rather than having trailing syntax noise. */
export function isLikelyTruncatedToolInput(rawInput: string, options: { finishReason?: string } = {}): boolean {
  if (options.finishReason === 'length') {
    return true;
  }

  const stripped = stripJsonCodeFence(rawInput);
  const scan = scanJsonObjectState(stripped);

  if (scan.balancedPrefix !== null) {
    return false;
  }

  return scan.inString || scan.endedAbruptly;
}

function buildTruncatedSplitError(toolName: string): Error {
  return new Error(
    `Tool call input for ${toolName} was truncated before finishing. Nothing was written. Split the file into smaller writes (under ~200 lines each) and retry.`,
  );
}

function trySafeObjectRepair(
  rawInput: string,
  schema: typeof writeInputSchema | typeof replaceLinesInputSchema,
): Record<string, unknown> | null {
  const stripped = stripJsonCodeFence(rawInput);
  const scan = scanJsonObjectState(stripped);

  // Never close an unterminated string or fabricate missing values on truncated output.
  if (scan.inString || scan.endedAbruptly || scan.openBrackets > 0) {
    return null;
  }

  const candidate =
    scan.balancedPrefix ??
    (scan.openBraces > 0 && stripped.trimStart().startsWith('{')
      ? `${stripped.trimEnd()}${'}'.repeat(scan.openBraces)}`
      : null);

  if (!candidate) {
    return null;
  }

  const parsed = parseInput(candidate);

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }

  const validated = schema.safeParse(parsed);

  return validated.success ? (validated.data as Record<string, unknown>) : null;
}

function normalizeLineRange(range: unknown): unknown {
  if (typeof range === 'string') {
    const json = parseInput(range);

    if (json !== undefined) {
      range = json;
    } else {
      const pair =
        /^\s*\{\s*(start|end)\s*:\s*(\d+)\s*,\s*(start|end)\s*:\s*(\d+)\s*\}\s*\}\s*$|^\s*\{\s*(start|end)\s*:\s*(\d+)\s*,\s*(start|end)\s*:\s*(\d+)\s*\}\s*$/.exec(
          range,
        );

      if (pair) {
        const k1 = pair[1] ?? pair[5];
        const v1 = pair[2] ?? pair[6];
        const k2 = pair[3] ?? pair[7];
        const v2 = pair[4] ?? pair[8];

        if (k1 && k2 && k1 !== k2) {
          return { [k1]: Number(v1), [k2]: Number(v2) };
        }
      }
    }
  }

  return Array.isArray(range) && range.length === 2 ? { start: range[0], end: range[1] } : range;
}

/** Correct safe structural JSON/schema mistakes for file edit tools; refuse truncated inputs explicitly. */
export const repairProjectPatchCall: ToolCallRepairFunction<ToolSet> = async ({ toolCall, error }) => {
  if (!InvalidToolInputError.isInstance(error)) {
    return null;
  }

  if (toolCall.toolName === 'project_write_file' || toolCall.toolName === 'project_replace_lines') {
    if (isLikelyTruncatedToolInput(toolCall.input)) {
      throw buildTruncatedSplitError(toolCall.toolName);
    }

    const schema = toolCall.toolName === 'project_write_file' ? writeInputSchema : replaceLinesInputSchema;
    const repaired = trySafeObjectRepair(toolCall.input, schema);

    return repaired ? { ...toolCall, input: JSON.stringify(repaired) } : null;
  }

  if (toolCall.toolName !== 'project_patch_file') {
    return null;
  }

  const input = parseInput(toolCall.input);

  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return null;
  }

  const { replacementReason, ...args } = input as Record<string, unknown>;
  const range = normalizeLineRange(args.lineRange);

  if (replacementReason !== undefined && typeof replacementReason !== 'string') {
    return null;
  }

  if (range === args.lineRange && replacementReason === undefined) {
    return null;
  }

  if (range !== args.lineRange) {
    args.lineRange = range;
  }

  const repaired = patchInputSchema.safeParse(args);

  return repaired.success ? { ...toolCall, input: JSON.stringify(repaired.data) } : null;
};

/** Report schema requirements without including the raw call, values, or arbitrary field names. */
export function getProjectPatchInputHint(rawInput: string) {
  const input = parseInput(rawInput);

  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return 'Send one valid JSON object with the patch arguments.';
  }

  const result = patchInputSchema.safeParse(input);

  if (result.success) {
    return 'Use the declared patch input schema.';
  }

  const hints = result.error.issues.map((issue) => {
    if (issue.code === 'unrecognized_keys') {
      return issue.path.length === 0 && issue.keys.length === 1 && issue.keys[0] === 'replacementReason'
        ? 'Remove replacementReason. It belongs to project_write_file.'
        : 'Remove fields outside the patch schema.';
    }

    switch (issue.path[0]) {
      case 'lineRange':
        return 'Use lineRange as an object with positive integer start and end fields.';
      case 'expectedRevision':
        return 'Copy expectedRevision from the latest numbered read.';
      case 'path':
        return 'Supply the file path as a non-empty string.';
      case 'newText':
        return 'Supply newText as a string with the replacement code.';
      case 'oldText':
        return 'Supply a non-empty oldText string for an exact-match patch.';
      case 'expectedContent':
        return 'Omit expectedContent when patching a numbered range.';
      default:
        return 'Supply exactly one of lineRange or oldText. For numbered edits, use project_replace_lines with startLine and endLine from the read.';
    }
  });

  return [...new Set(hints)].join(' ');
}

export function getProjectWriteInputHint(rawInput: string) {
  const input = parseInput(rawInput);

  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length === 0) {
    return 'Send one complete JSON object with path and content. If a long source response was cut off, split the implementation into smaller complete files.';
  }

  const result = writeInputSchema.safeParse(input);

  if (result.success) {
    return 'Use the declared file write input schema.';
  }

  const hints = result.error.issues.map((issue) => {
    switch (issue.path[0]) {
      case 'path':
        return 'Supply the file path as a non-empty string.';
      case 'content':
        return 'Supply the complete file contents as a string with real line breaks.';
      case 'overwrite':
        return 'Supply overwrite as a boolean or omit it.';
      case 'replacementReason':
        return 'Omit replacementReason or supply a string of at most 500 characters.';
      default:
        return 'Remove fields outside the file write schema.';
    }
  });

  return [...new Set(hints)].join(' ');
}

export function getProjectReplaceLinesInputHint(rawInput: string) {
  const input = parseInput(rawInput);

  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length === 0) {
    return 'Send one complete JSON object with path, startLine, endLine, expectedRevision, and newText. For a full-file replacement, use project_write_file with complete source.';
  }

  const result = replaceLinesInputSchema.safeParse(input);

  if (result.success) {
    return 'Use the declared numbered edit input schema.';
  }

  const hints = result.error.issues.map((issue) => {
    switch (issue.path[0]) {
      case 'path':
        return 'Supply the file path as a non-empty string.';
      case 'startLine':
      case 'endLine':
        return 'Supply startLine and endLine as positive JSON integers from the numbered read.';
      case 'expectedRevision':
        return 'Copy the entire revision from the latest numbered read into expectedRevision.';
      case 'newText':
        return 'Supply newText as a string with the complete replacement lines.';
      default:
        return 'Remove fields outside the numbered edit schema.';
    }
  });

  return [...new Set(hints)].join(' ');
}
