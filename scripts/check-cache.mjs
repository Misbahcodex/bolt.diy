import path from 'node:path';
import { createServer } from 'vite';
import { z } from 'zod';

const DEEPSEEK_API_URL = 'https://api.deepseek.com/chat/completions';
const CACHE_WARM_DELAY_MS = 5000;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildSortedDeepSeekTools(toolsRecord) {
  return Object.keys(toolsRecord)
    .sort((a, b) => a.localeCompare(b))
    .map((name) => {
      const def = toolsRecord[name];

      return {
        type: 'function',
        function: {
          name,
          description: def.description,
          parameters: z.toJSONSchema(def.inputSchema),
        },
      };
    });
}

async function sendDeepSeekChat(apiKey, payload) {
  const response = await fetch(DEEPSEEK_API_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: 'deepseek-flash',
      max_tokens: 32,
      thinking: { type: 'disabled' },
      stream: false,
      ...payload,
    }),
  });

  const text = await response.text();

  if (!response.ok) {
    throw new Error(`DeepSeek API returned HTTP ${response.status}: ${text.slice(0, 300)}`);
  }

  const json = JSON.parse(text);
  const usage = json.usage ?? {};

  return {
    promptTokens: Number(usage.prompt_tokens ?? 0),
    cacheHitTokens: usage.prompt_cache_hit_tokens ?? 0,
    cacheMissTokens: usage.prompt_cache_miss_tokens ?? Number(usage.prompt_tokens ?? 0),
    completionTokens: Number(usage.completion_tokens ?? 0),
  };
}

async function main() {
  const apiKey = process.env.DEEPSEEK_API_KEY?.trim();

  if (!apiKey) {
    console.error('Error: DEEPSEEK_API_KEY is not set in the environment.');
    console.error('Set it and re-run without printing the key:');
    console.error('  PowerShell: $env:DEEPSEEK_API_KEY="sk-..."; npm run check:cache');
    console.error('  Bash/zsh:   DEEPSEEK_API_KEY="sk-..." npm run check:cache');
    process.exitCode = 1;

    return;
  }

  const vite = await createServer({
    configFile: false,
    resolve: {
      alias: {
        '~': path.resolve(process.cwd(), 'app'),
      },
    },
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
    optimizeDeps: { noDiscovery: true },
  });

  try {
    const [
      { getProjectToolPrompt },
      { withDevelopmentCommentaryWorkstyle },
      { getWebResearchInstructions },
      { getProjectToolNames, projectToolDefinitions },
      { createAgentLoopTools },
    ] = await Promise.all([
      vite.ssrLoadModule('/app/lib/common/prompts/project-tools.ts'),
      vite.ssrLoadModule('/app/lib/.server/llm/prompt-workstyle.ts'),
      vite.ssrLoadModule('/app/lib/.server/llm/prompt-web-tools.ts'),
      vite.ssrLoadModule('/app/lib/runtime/projectMcp.shared.ts'),
      vite.ssrLoadModule('/app/lib/.server/llm/agent-loop.ts'),
    ]);

    const projectTools = Object.fromEntries(
      getProjectToolNames(true).map((name) => [name, projectToolDefinitions[name]]),
    );
    const dummyLoop = createAgentLoopTools([], true, true, Object.keys(projectTools));
    const allToolsRecord = { ...projectTools, ...dummyLoop.tools };
    const stableTools = buildSortedDeepSeekTools(allToolsRecord);

    const staticSystem = [
      withDevelopmentCommentaryWorkstyle(
        getProjectToolPrompt({
          cwd: '/home/project',
          allowedHtmlElements: [],
          modificationTagName: 'boltArtifact',
          projectTools: true,
        }),
      ),
      getWebResearchInstructions({
        browserUseToolNames: [],
        webToolNames: ['web_search', 'web_fetch'],
      }),
    ]
      .filter(Boolean)
      .join('\n\n');

    const totalPrefixChars = JSON.stringify(stableTools).length + staticSystem.length;
    const approxPrefixTokens = Math.round(totalPrefixChars / 4);

    if (approxPrefixTokens <= 1024) {
      throw new Error(`Prefix too small for cache check (~${approxPrefixTokens} tokens <= 1024).`);
    }

    const nonce = Date.now();
    const userPromptStable = `Build a compact task tracker app (cache check run ${nonce}-stable).`;
    const planArgs = {
      goal: 'Build a compact task tracker',
      steps: ['Plan', 'Write files', 'Verify'],
      criteria: [{ id: 'app', description: 'App renders and builds cleanly' }],
      requiresPreview: true,
    };

    console.log(`Prefix size: ${totalPrefixChars} chars (~${approxPrefixTokens} tokens estimated, > 1024 threshold).`);
    console.log('\n--- Pass 1: Stable Prefix (constant sorted tools + static system + trailing dynamic tail) ---');

    const stableReq1 = await sendDeepSeekChat(apiKey, {
      tools: stableTools,
      tool_choice: { type: 'function', function: { name: 'agent_plan' } },
      messages: [
        { role: 'system', content: staticSystem },
        { role: 'user', content: userPromptStable },
        {
          role: 'user',
          content: 'NEXT REQUIRED ACTION: Call agent_plan first.',
        },
      ],
    });
    console.log('Request 1 (Step 1):', stableReq1);

    await sleep(CACHE_WARM_DELAY_MS);

    const stableReq2 = await sendDeepSeekChat(apiKey, {
      tools: stableTools,
      tool_choice: 'required',
      messages: [
        { role: 'system', content: staticSystem },
        { role: 'user', content: userPromptStable },
        {
          role: 'assistant',
          content: null,
          tool_calls: [
            {
              id: 'call_plan_cache_1',
              type: 'function',
              function: { name: 'agent_plan', arguments: JSON.stringify(planArgs) },
            },
          ],
        },
        {
          role: 'tool',
          tool_call_id: 'call_plan_cache_1',
          content: JSON.stringify({ plan: planArgs }),
        },
        {
          role: 'user',
          content: 'NEXT REQUIRED ACTION: Use project_write_file to create src/App.tsx.',
        },
      ],
    });
    console.log('Request 2 (Step 2):', stableReq2);

    console.log('\n--- Pass 2: Simulated Old Behavior (changed tools + mutated system prompt per step) ---');
    const userPromptOld = `Build a compact task tracker app (cache check run ${nonce}-old).`;
    const oldStep1Tools = buildSortedDeepSeekTools({ agent_plan: allToolsRecord.agent_plan });
    const oldStep2Tools = buildSortedDeepSeekTools(
      Object.fromEntries(
        Object.entries(allToolsRecord).filter(([name]) => name !== 'agent_plan' && name !== 'project_run_command'),
      ),
    );

    const oldReq1 = await sendDeepSeekChat(apiKey, {
      tools: oldStep1Tools,
      tool_choice: { type: 'function', function: { name: 'agent_plan' } },
      messages: [
        {
          role: 'system',
          content: `${staticSystem}\n\nCurrent agent loop state:\nNEXT REQUIRED ACTION: Call ONLY agent_plan in this step.`,
        },
        { role: 'user', content: userPromptOld },
      ],
    });
    console.log('Old Request 1 (Step 1):', oldReq1);

    await sleep(CACHE_WARM_DELAY_MS);

    const oldReq2 = await sendDeepSeekChat(apiKey, {
      tools: oldStep2Tools,
      tool_choice: 'required',
      messages: [
        {
          role: 'system',
          content: `${staticSystem}\n\nCurrent agent loop state:\nNEXT REQUIRED ACTION: Use project_write_file to create files.`,
        },
        { role: 'user', content: userPromptOld },
        {
          role: 'assistant',
          content: null,
          tool_calls: [
            {
              id: 'call_plan_old_1',
              type: 'function',
              function: { name: 'agent_plan', arguments: JSON.stringify(planArgs) },
            },
          ],
        },
        {
          role: 'tool',
          tool_call_id: 'call_plan_old_1',
          content: JSON.stringify({ plan: planArgs }),
        },
      ],
    });
    console.log('Old Request 2 (Step 2):', oldReq2);

    console.table([
      {
        mode: 'stable-prefix',
        request: 'Step 1',
        promptTokens: stableReq1.promptTokens,
        cacheHitTokens: stableReq1.cacheHitTokens,
        cacheMissTokens: stableReq1.cacheMissTokens,
      },
      {
        mode: 'stable-prefix',
        request: 'Step 2 (same prefix)',
        promptTokens: stableReq2.promptTokens,
        cacheHitTokens: stableReq2.cacheHitTokens,
        cacheMissTokens: stableReq2.cacheMissTokens,
      },
      {
        mode: 'old-dynamic-prefix',
        request: 'Step 1',
        promptTokens: oldReq1.promptTokens,
        cacheHitTokens: oldReq1.cacheHitTokens,
        cacheMissTokens: oldReq1.cacheMissTokens,
      },
      {
        mode: 'old-dynamic-prefix',
        request: 'Step 2 (changed tools+sys)',
        promptTokens: oldReq2.promptTokens,
        cacheHitTokens: oldReq2.cacheHitTokens,
        cacheMissTokens: oldReq2.cacheMissTokens,
      },
    ]);
  } finally {
    await vite.close();
  }
}

main().catch((error) => {
  console.error('Cache check failed:', error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
