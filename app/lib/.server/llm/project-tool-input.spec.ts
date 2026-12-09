import { simulateReadableStream, streamText, toUIMessageStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it } from 'vitest';
import { repairProjectPatchCall } from './project-tool-input';
import { toSafeStreamErrorMessage } from '~/lib/.server/api/errors';
import { projectToolDefinitions } from '~/lib/runtime/projectMcp.shared';

const patch = {
  path: '/home/project/tailwind.config.js',
  expectedRevision: 'a'.repeat(64),
  lineRange: { start: 1, end: 11 },
  newText: 'export default { content: [] };',
};

async function streamPatch(input: Record<string, unknown>) {
  const model = new MockLanguageModelV4({
    doStream: async () => ({
      stream: simulateReadableStream({
        chunks: [
          {
            type: 'tool-call' as const,
            toolCallId: 'tailwind-edit',
            toolName: 'project_patch_file',
            input: JSON.stringify(input),
          },
          {
            type: 'finish' as const,
            finishReason: { unified: 'tool-calls' as const, raw: 'tool_calls' },
            usage: {
              inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
              outputTokens: { total: 1, text: 1, reasoning: 0 },
            },
          },
        ],
      }),
    }),
  });

  const result = await streamText({
    model,
    prompt: 'Update the Tailwind config.',
    toolChoice: 'required',
    tools: { project_patch_file: projectToolDefinitions.project_patch_file },
    repairToolCall: repairProjectPatchCall,
  });

  const chunks = await Array.fromAsync(toUIMessageStream({ stream: result.stream, onError: toSafeStreamErrorMessage }));
  expect(model.doStreamCalls).toHaveLength(1);

  return chunks;
}

describe('project patch call repair', () => {
  it('repairs the captured stringified range without changing its revision or replacement text', async () => {
    const chunks = await streamPatch({ ...patch, lineRange: '{start: 1, end: 11}' });

    expect(chunks.filter((chunk) => chunk.type.startsWith('tool-input'))).toEqual([
      expect.objectContaining({ type: 'tool-input-available', toolCallId: 'tailwind-edit', input: patch }),
    ]);
  });

  it.each([[1, 11], patch.lineRange].map((lineRange) => ({ lineRange })))(
    'repairs the reported $lineRange call with an extraneous replacementReason',
    async ({ lineRange }) => {
      const chunks = await streamPatch({ ...patch, lineRange, replacementReason: 'Update config' });

      expect(chunks.filter((chunk) => chunk.type.startsWith('tool-input'))).toEqual([
        expect.objectContaining({ type: 'tool-input-available', toolCallId: 'tailwind-edit', input: patch }),
      ]);
      expect(chunks.some((chunk) => chunk.type === 'tool-output-available')).toBe(false);
    },
  );

  it.each([
    { fields: { lineRange: [1, 11, 12] }, hint: 'positive integer start and end' },
    { fields: { lineRange: [0, 11] }, hint: 'positive integer start and end' },
    { fields: { lineRange: '{start: 1, start: 11}' }, hint: 'positive integer start and end' },
    { fields: { lineRange: [1, 11], expectedRevision: 'invalid' }, hint: 'Copy expectedRevision' },
    { fields: { unexpectedField: 'sensitive-value' }, hint: 'Remove fields outside the patch schema' },
  ])('returns a safe field-specific error when automatic repair would require guessing', async ({ fields, hint }) => {
    const chunks = await streamPatch({ ...patch, ...fields, replacementReason: 'sensitive-value' });
    const invalid = chunks.find((chunk) => chunk.type === 'tool-input-error');

    expect(chunks.some((chunk) => chunk.type === 'tool-input-available')).toBe(false);
    expect(invalid?.errorText).toContain(hint);
    expect(invalid?.errorText).not.toMatch(/sensitive-value|unexpectedField/);
  });
});

async function streamRawToolCall(toolName: string, rawInput: string) {
  const tool = projectToolDefinitions[toolName as keyof typeof projectToolDefinitions];

  const model = new MockLanguageModelV4({
    doStream: async () => ({
      stream: simulateReadableStream({
        chunks: [
          {
            type: 'tool-call' as const,
            toolCallId: `${toolName}-call`,
            toolName,
            input: rawInput,
          },
          {
            type: 'finish' as const,
            finishReason: { unified: 'tool-calls' as const, raw: 'tool_calls' },
            usage: {
              inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
              outputTokens: { total: 1, text: 1, reasoning: 0 },
            },
          },
        ],
      }),
    }),
  });

  const result = await streamText({
    model,
    prompt: 'Apply the project edit.',
    toolChoice: 'required',
    tools: { [toolName]: tool },
    repairToolCall: repairProjectPatchCall,
  });

  return Array.fromAsync(toUIMessageStream({ stream: result.stream, onError: toSafeStreamErrorMessage }));
}

describe('project_write_file and project_replace_lines tool call repair', () => {
  const validWrite = {
    path: 'src/App.tsx',
    content: 'export const App = () => <main>Hello</main>;\n',
  };
  const validReplace = {
    path: 'src/App.tsx',
    startLine: 1,
    endLine: 3,
    expectedRevision: 'b'.repeat(64),
    newText: 'export const x = 2;',
  };

  it('passes valid write_file and replace_lines JSON through cleanly', async () => {
    const writeChunks = await streamRawToolCall('project_write_file', JSON.stringify(validWrite));
    expect(writeChunks.filter((c) => c.type.startsWith('tool-input'))).toEqual([
      expect.objectContaining({ type: 'tool-input-available', input: validWrite }),
    ]);

    const replaceChunks = await streamRawToolCall('project_replace_lines', JSON.stringify(validReplace));
    expect(replaceChunks.filter((c) => c.type.startsWith('tool-input'))).toEqual([
      expect.objectContaining({ type: 'tool-input-available', input: validReplace }),
    ]);
  });

  it('repairs trailing garbage and missing closing brace when string content is already terminated', async () => {
    const trailingWrite = `${JSON.stringify(validWrite)}} extra trailing text`;
    const writeRepaired = await streamRawToolCall('project_write_file', trailingWrite);
    expect(writeRepaired.filter((c) => c.type.startsWith('tool-input'))).toEqual([
      expect.objectContaining({ type: 'tool-input-available', input: validWrite }),
    ]);

    const unclosedBraceWrite = JSON.stringify(validWrite).slice(0, -1);
    const writeClosed = await streamRawToolCall('project_write_file', unclosedBraceWrite);
    expect(writeClosed.filter((c) => c.type.startsWith('tool-input'))).toEqual([
      expect.objectContaining({ type: 'tool-input-available', input: validWrite }),
    ]);

    const trailingReplace = `\`\`\`json\n${JSON.stringify(validReplace)}\n\`\`\``;
    const replaceRepaired = await streamRawToolCall('project_replace_lines', trailingReplace);
    expect(replaceRepaired.filter((c) => c.type.startsWith('tool-input'))).toEqual([
      expect.objectContaining({ type: 'tool-input-available', input: validReplace }),
    ]);

    const unclosedBraceReplace = JSON.stringify(validReplace).slice(0, -1);
    const replaceClosed = await streamRawToolCall('project_replace_lines', unclosedBraceReplace);
    expect(replaceClosed.filter((c) => c.type.startsWith('tool-input'))).toEqual([
      expect.objectContaining({ type: 'tool-input-available', input: validReplace }),
    ]);
  });

  it('refuses truncated unterminated string inputs, writes nothing, and tells the model to split under ~200 lines', async () => {
    const truncatedWrite = '{"path":"src/Big.tsx","content":"line 1\\nline 2\\nunfinished';
    const writeChunks = await streamRawToolCall('project_write_file', truncatedWrite);
    expect(writeChunks.some((c) => c.type === 'tool-input-available')).toBe(false);

    const writeErr = writeChunks.find((c) => c.type === 'tool-input-error');
    expect(writeErr?.errorText).toMatch(/split.*200 lines/i);

    const truncatedReplace = `{"path":"src/Big.tsx","startLine":1,"endLine":5,"expectedRevision":"${'b'.repeat(64)}","newText":"line 1\\nline 2`;
    const replaceChunks = await streamRawToolCall('project_replace_lines', truncatedReplace);
    expect(replaceChunks.some((c) => c.type === 'tool-input-available')).toBe(false);

    const replaceErr = replaceChunks.find((c) => c.type === 'tool-input-error');
    expect(replaceErr?.errorText).toMatch(/split.*200 lines/i);
  });

  it('refuses unrecoverable malformed JSON without repairing', async () => {
    const malformedWrite = '{path: not-json';
    const writeChunks = await streamRawToolCall('project_write_file', malformedWrite);
    expect(writeChunks.some((c) => c.type === 'tool-input-available')).toBe(false);
    expect(writeChunks.some((c) => c.type === 'tool-input-error')).toBe(true);

    const malformedReplace = '{ "startLine": [broken';
    const replaceChunks = await streamRawToolCall('project_replace_lines', malformedReplace);
    expect(replaceChunks.some((c) => c.type === 'tool-input-available')).toBe(false);
    expect(replaceChunks.some((c) => c.type === 'tool-input-error')).toBe(true);
  });
});
