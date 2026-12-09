import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isStepCount } from 'ai';

const DEEPSEEK_API_URL = 'https://api.deepseek.com/chat/completions';
const STEP_DELAY_MS = 3000;
const MAX_ALLOWED_WORST_CASE_USD = 0.05;
const LIVE_MAX_OUTPUT_TOKENS = 16;

// Wednesday 02:00 UTC lies squarely inside DeepSeek's 01:00 - 04:00 UTC weekday peak window.
export const DEEPSEEK_PEAK_TIMESTAMP = new Date('2026-12-09T02:00:00.000Z');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeDummyCaptureSseResponse() {
  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(
        encoder.encode(
          `data: ${JSON.stringify({
            id: 'chatcmpl-capture',
            object: 'chat.completion.chunk',
            model: 'deepseek-flash',
            choices: [{ index: 0, delta: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 100, completion_tokens: 1, prompt_cache_hit_tokens: 0, total_tokens: 101 },
          })}\n\n`,
        ),
      );
      controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      controller.close();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
  });
}

function buildRealisticStepScenarios() {
  const plan = {
    goal: 'Build a personal finance & expense tracker dashboard with category filters, monthly budget progress bars, CSV export, and dark mode.',
    steps: [
      'Inspect starter files and dependencies',
      'Create typed expense data model and analytics selectors',
      'Build BudgetChart and App dashboard components',
      'Run production build and verify running dev server preview',
    ],
    criteria: [
      { id: 'model', description: 'Expense dataset, categories, and CSV exporter exist with strict TypeScript types.' },
      {
        id: 'ui',
        description: 'Dashboard renders KPI cards, category filter pills, budget progress bars, and dark mode toggle.',
      },
      { id: 'verify', description: 'npm run build exits 0 and dev server preview is ready.' },
    ],
    requiresPreview: true,
  };

  const starterPkgJson = JSON.stringify(
    {
      name: 'orix-expense-tracker',
      private: true,
      version: '0.1.0',
      type: 'module',
      scripts: {
        dev: 'vite',
        build: 'vite build',
      },
      dependencies: {
        'lucide-react': '^0.460.0',
        react: '^18.3.1',
        'react-dom': '^18.3.1',
      },
      devDependencies: {
        '@vitejs/plugin-react': '^4.3.4',
        typescript: '^5.6.3',
        vite: '^5.4.11',
      },
    },
    null,
    2,
  );

  const starterIndexHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>ORIX Starter</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>`;

  const starterAppTsx = `export function App() {
  return <main className="p-8">Starter App</main>;
}
export default App;`;

  const transactionsSource = `export type ExpenseCategory = 'Housing' | 'Groceries' | 'Transport' | 'Utilities' | 'Dining' | 'Software';

export interface ExpenseRecord {
  id: string;
  date: string;
  merchant: string;
  category: ExpenseCategory;
  amount: number;
  recurring: boolean;
  notes?: string;
}

export interface CategoryBudget {
  category: ExpenseCategory;
  monthlyLimit: number;
  accentColor: string;
}

export const CATEGORY_BUDGETS: CategoryBudget[] = [
  { category: 'Housing', monthlyLimit: 2200, accentColor: '#2563eb' },
  { category: 'Groceries', monthlyLimit: 650, accentColor: '#16a34a' },
  { category: 'Transport', monthlyLimit: 320, accentColor: '#0891b2' },
  { category: 'Utilities', monthlyLimit: 280, accentColor: '#ca8a04' },
  { category: 'Dining', monthlyLimit: 350, accentColor: '#dc2626' },
  { category: 'Software', monthlyLimit: 180, accentColor: '#9333ea' },
];

export const INITIAL_EXPENSES: ExpenseRecord[] = [
  { id: 'tx-101', date: '2026-12-01', merchant: 'Oakridge Properties', category: 'Housing', amount: 2150.0, recurring: true },
  { id: 'tx-102', date: '2026-12-02', merchant: 'FreshMarket Co-op', category: 'Groceries', amount: 148.4, recurring: false },
  { id: 'tx-103', date: '2026-12-03', merchant: 'Metro Transit Pass', category: 'Transport', amount: 96.0, recurring: true },
  { id: 'tx-104', date: '2026-12-04', merchant: 'City Fiber & Power', category: 'Utilities', amount: 184.25, recurring: true },
  { id: 'tx-105', date: '2026-12-05', merchant: 'Linear & Figma Suite', category: 'Software', amount: 64.0, recurring: true },
  { id: 'tx-106', date: '2026-12-06', merchant: 'Harbor Noodle House', category: 'Dining', amount: 52.8, recurring: false },
  { id: 'tx-107', date: '2026-12-07', merchant: 'Trader Pantry', category: 'Groceries', amount: 192.15, recurring: false },
  { id: 'tx-108', date: '2026-12-08', merchant: 'Apex Cloud Hosting', category: 'Software', amount: 88.5, recurring: true },
];

export function summarizeCategorySpend(expenses: ExpenseRecord[]) {
  return CATEGORY_BUDGETS.map((budget) => {
    const spent = expenses
      .filter((item) => item.category === budget.category)
      .reduce((sum, item) => sum + item.amount, 0);
    const utilizationPct = Math.min(100, Math.round((spent / budget.monthlyLimit) * 100));

    return {
      ...budget,
      spent,
      remaining: Math.max(0, Number((budget.monthlyLimit - spent).toFixed(2))),
      utilizationPct,
      overBudget: spent > budget.monthlyLimit,
    };
  });
}

export function serializeExpensesCsv(expenses: ExpenseRecord[]): string {
  const header = ['id', 'date', 'merchant', 'category', 'amount', 'recurring'].join(',');
  const rows = expenses.map((row) =>
    [row.id, row.date, JSON.stringify(row.merchant), row.category, row.amount.toFixed(2), row.recurring].join(','),
  );

  return [header, ...rows].join('\\n');
}`;

  const budgetChartSource = `import { summarizeCategorySpend, type ExpenseRecord } from '../data/transactions';

interface BudgetChartProps {
  expenses: ExpenseRecord[];
  selectedCategory: string;
  onSelectCategory: (category: string) => void;
}

export function BudgetChart({ expenses, selectedCategory, onSelectCategory }: BudgetChartProps) {
  const summary = summarizeCategorySpend(expenses);
  const totalBudget = summary.reduce((sum, item) => sum + item.monthlyLimit, 0);
  const totalSpent = summary.reduce((sum, item) => sum + item.spent, 0);

  return (
    <section
      aria-label="Monthly budget progress"
      className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900"
    >
      <div className="mb-4 flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">Monthly Budget Allocation</h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            \${totalSpent.toFixed(2)} spent of \${totalBudget.toFixed(2)} planned
          </p>
        </div>
        {selectedCategory !== 'All' && (
          <button
            type="button"
            onClick={() => onSelectCategory('All')}
            className="rounded-lg border border-slate-200 px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            Clear filter
          </button>
        )}
      </div>

      <div className="space-y-4">
        {summary.map((item) => {
          const isActive = selectedCategory === item.category;

          return (
            <button
              key={item.category}
              type="button"
              onClick={() => onSelectCategory(isActive ? 'All' : item.category)}
              className={\`block w-full rounded-xl p-2 text-left transition \${
                isActive ? 'bg-slate-100 ring-1 ring-blue-500 dark:bg-slate-800' : 'hover:bg-slate-50 dark:hover:bg-slate-800/60'
              }\`}
            >
              <div className="mb-1 flex items-center justify-between text-sm">
                <span className="font-medium text-slate-800 dark:text-slate-200">{item.category}</span>
                <span className="tabular-nums text-slate-600 dark:text-slate-300">
                  \${item.spent.toFixed(2)} / \${item.monthlyLimit.toFixed(2)} ({item.utilizationPct}%)
                </span>
              </div>
              <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700">
                <div
                  className="h-full rounded-full transition-all duration-300"
                  style={{
                    width: \`\${item.utilizationPct}%\`,
                    backgroundColor: item.overBudget ? '#ef4444' : item.accentColor,
                  }}
                />
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
}`;

  const appSource = `import { Download, Moon, Plus, Sun } from 'lucide-react';
import { useMemo, useState } from 'react';
import { BudgetChart } from './components/BudgetChart';
import {
  CATEGORY_BUDGETS,
  INITIAL_EXPENSES,
  serializeExpensesCsv,
  type ExpenseCategory,
  type ExpenseRecord,
} from './data/transactions';

export function App() {
  const [expenses, setExpenses] = useState<ExpenseRecord[]>(INITIAL_EXPENSES);
  const [selectedCategory, setSelectedCategory] = useState<string>('All');
  const [searchQuery, setSearchQuery] = useState('');
  const [darkMode, setDarkMode] = useState(false);

  const visibleExpenses = useMemo(() => {
    return expenses.filter((item) => {
      const matchesCat = selectedCategory === 'All' || item.category === selectedCategory;
      const matchesSearch = item.merchant.toLowerCase().includes(searchQuery.trim().toLowerCase());
      return matchesCat && matchesSearch;
    });
  }, [expenses, selectedCategory, searchQuery]);

  const totalSpend = useMemo(
    () => visibleExpenses.reduce((sum, item) => sum + item.amount, 0),
    [visibleExpenses],
  );

  const handleExportCsv = () => {
    const blob = new Blob([serializeExpensesCsv(visibleExpenses)], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'expenses.csv';
    link.click();
    URL.revokeObjectURL(url);
  };

  const handleAddSampleExpense = () => {
    const categories = CATEGORY_BUDGETS.map((b) => b.category);
    const nextCategory: ExpenseCategory = categories[expenses.length % categories.length];
    const nextItem: ExpenseRecord = {
      id: \`tx-\${109 + expenses.length}\`,
      date: '2026-12-09',
      merchant: 'Studio Coffee Roasters',
      category: nextCategory,
      amount: 24.5,
      recurring: false,
    };
    setExpenses((prev) => [nextItem, ...prev]);
  };

  return (
    <div className={darkMode ? 'dark' : ''}>
      <div className="min-h-screen bg-slate-50 text-slate-900 transition-colors dark:bg-slate-950 dark:text-slate-100">
        <div className="mx-auto max-w-5xl space-y-6 px-4 py-8">
          <header className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h1 className="text-2xl font-bold tracking-tight">PulseLedger Expense Tracker</h1>
              <p className="text-sm text-slate-500 dark:text-slate-400">
                Filtered total: \${totalSpend.toFixed(2)} across {visibleExpenses.length} transactions
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleAddSampleExpense}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-700"
              >
                <Plus className="h-4 w-4" /> Quick Add
              </button>
              <button
                type="button"
                onClick={handleExportCsv}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                <Download className="h-4 w-4" /> Export CSV
              </button>
              <button
                type="button"
                aria-label="Toggle dark mode"
                onClick={() => setDarkMode((prev) => !prev)}
                className="rounded-lg border border-slate-200 bg-white p-2 text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                {darkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
              </button>
            </div>
          </header>

          <div className="flex flex-wrap items-center gap-2">
            {['All', ...CATEGORY_BUDGETS.map((b) => b.category)].map((category) => (
              <button
                key={category}
                type="button"
                onClick={() => setSelectedCategory(category)}
                className={\`rounded-full px-3 py-1 text-xs font-medium transition \${
                  selectedCategory === category
                    ? 'bg-slate-900 text-white dark:bg-blue-500'
                    : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-100 dark:bg-slate-900 dark:text-slate-300 dark:ring-slate-700'
                }\`}
              >
                {category}
              </button>
            ))}
            <input
              type="search"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder="Search merchant..."
              className="ml-auto rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-900"
            />
          </div>

          <BudgetChart
            expenses={expenses}
            selectedCategory={selectedCategory}
            onSelectCategory={setSelectedCategory}
          />
        </div>
      </div>
    </div>
  );
}
export default App;`;

  const baseFiles = {
    '/home/project/package.json': { type: 'file', content: starterPkgJson },
    '/home/project/index.html': { type: 'file', content: starterIndexHtml },
    '/home/project/src/App.tsx': { type: 'file', content: starterAppTsx },
  };

  const userPrompt = {
    id: 'msg-user-1',
    role: 'user',
    parts: [
      {
        type: 'text',
        text: 'Build a personal finance & expense tracker dashboard with category filters, monthly budget progress bars, CSV export, and dark mode.',
      },
    ],
  };

  const partPlan = {
    type: 'tool-agent_plan',
    toolCallId: 'call_step_1_plan',
    state: 'output-available',
    input: plan,
    output: { plan },
  };

  const partList = {
    type: 'tool-project_list_paths',
    toolCallId: 'call_step_2_list',
    state: 'output-available',
    input: { path: '.' },
    output: {
      paths: [
        'package.json',
        'index.html',
        'tsconfig.json',
        'vite.config.ts',
        'src/main.tsx',
        'src/App.tsx',
        'src/index.css',
      ],
    },
  };

  const partRead = {
    type: 'tool-project_read_file',
    toolCallId: 'call_step_3_read',
    state: 'output-available',
    input: { path: 'src/App.tsx', numbered: true },
    output: {
      path: 'src/App.tsx',
      lineCount: 4,
      revision: 'rev-app-1',
      numberedContent: starterAppTsx,
      packageJson: starterPkgJson,
      indexHtml: starterIndexHtml,
    },
  };

  const partWriteData = {
    type: 'tool-project_write_file',
    toolCallId: 'call_step_4_data',
    state: 'output-available',
    input: { path: 'src/data/transactions.ts', content: transactionsSource },
    output: { path: 'src/data/transactions.ts', written: true, changed: true, lineCount: 64 },
  };

  const partWriteChart = {
    type: 'tool-project_write_file',
    toolCallId: 'call_step_5_chart',
    state: 'output-available',
    input: { path: 'src/components/BudgetChart.tsx', content: budgetChartSource },
    output: { path: 'src/components/BudgetChart.tsx', written: true, changed: true, lineCount: 68 },
  };

  const partWriteApp = {
    type: 'tool-project_write_file',
    toolCallId: 'call_step_6_app',
    state: 'output-available',
    input: { path: 'src/App.tsx', content: appSource },
    output: { path: 'src/App.tsx', written: true, changed: true, lineCount: 118 },
  };

  const partRunBuild = {
    type: 'tool-project_run_command',
    toolCallId: 'call_step_7_build',
    state: 'output-available',
    input: { command: 'npm run build', purpose: 'test' },
    output: {
      processId: 'proc-build-1',
      command: 'npm run build',
      purpose: 'test',
      status: 'exited',
      exitCode: 0,
      output:
        'vite v5.4.11 building for production...\n✓ 1432 modules transformed.\ndist/index.html                   0.46 kB │ gzip:  0.30 kB\ndist/assets/index-B72fK82a.css   14.82 kB │ gzip:  3.61 kB\ndist/assets/index-D89dQ2pL.js   192.41 kB │ gzip: 61.18 kB\n✓ built in 1.84s',
    },
  };

  const partRunDev = {
    type: 'tool-project_run_command',
    toolCallId: 'call_step_7b_dev',
    state: 'output-available',
    input: { command: 'npm run dev', purpose: 'run' },
    output: {
      processId: 'proc-dev-1',
      command: 'npm run dev',
      purpose: 'run',
      status: 'port-ready',
      url: 'http://localhost:5173',
      previewReady: true,
      output: 'VITE v5.4.11  ready in 215 ms\n➜  Local:   http://localhost:5173/',
    },
  };

  const stepGroups = [
    { step: 1, label: 'Step 1 (plan)', oldPhase: 'plan', groups: [], files: { ...baseFiles } },
    { step: 2, label: 'Step 2 (list files)', oldPhase: 'pre-edit', groups: [[partPlan]], files: { ...baseFiles } },
    {
      step: 3,
      label: 'Step 3 (read files)',
      oldPhase: 'pre-edit',
      groups: [[partPlan], [partList]],
      files: { ...baseFiles },
    },
    {
      step: 4,
      label: 'Step 4 (write transactions)',
      oldPhase: 'pre-edit',
      groups: [[partPlan], [partList], [partRead]],
      files: { ...baseFiles },
    },
    {
      step: 5,
      label: 'Step 5 (write BudgetChart)',
      oldPhase: 'post-edit',
      groups: [[partPlan], [partList], [partRead], [partWriteData]],
      files: { ...baseFiles, '/home/project/src/data/transactions.ts': { type: 'file', content: transactionsSource } },
    },
    {
      step: 6,
      label: 'Step 6 (write App.tsx)',
      oldPhase: 'post-edit',
      groups: [[partPlan], [partList], [partRead], [partWriteData], [partWriteChart]],
      files: {
        ...baseFiles,
        '/home/project/src/data/transactions.ts': { type: 'file', content: transactionsSource },
        '/home/project/src/components/BudgetChart.tsx': { type: 'file', content: budgetChartSource },
      },
    },
    {
      step: 7,
      label: 'Step 7 (build + dev preview)',
      oldPhase: 'post-edit',
      groups: [[partPlan], [partList], [partRead], [partWriteData], [partWriteChart], [partWriteApp]],
      files: {
        ...baseFiles,
        '/home/project/src/data/transactions.ts': { type: 'file', content: transactionsSource },
        '/home/project/src/components/BudgetChart.tsx': { type: 'file', content: budgetChartSource },
        '/home/project/src/App.tsx': { type: 'file', content: appSource },
      },
    },
    {
      step: 8,
      label: 'Step 8 (agent_complete)',
      oldPhase: 'post-edit',
      groups: [
        [partPlan],
        [partList],
        [partRead],
        [partWriteData],
        [partWriteChart],
        [partWriteApp],
        [partRunBuild, partRunDev],
      ],
      files: {
        ...baseFiles,
        '/home/project/src/data/transactions.ts': { type: 'file', content: transactionsSource },
        '/home/project/src/components/BudgetChart.tsx': { type: 'file', content: budgetChartSource },
        '/home/project/src/App.tsx': { type: 'file', content: appSource },
      },
    },
  ];

  return stepGroups.map((entry) => ({
    ...entry,
    messages:
      entry.groups.length === 0
        ? [userPrompt]
        : [
            userPrompt,
            {
              id: 'msg-assistant-1',
              role: 'assistant',
              parts: entry.groups.flatMap((group) => [{ type: 'step-start' }, ...group]),
            },
          ],
  }));
}

function prefixSystemPrompt(messages, prefix) {
  return messages.map((msg, index) => {
    if (index === 0 && msg.role === 'system') {
      return {
        ...msg,
        content: `${prefix}${String(msg.content ?? '')}`,
      };
    }

    return { ...msg };
  });
}

export function toNonStreamingReplayPayload(capturedPayload, overrides = {}) {
  const payload = {
    ...capturedPayload,
    ...overrides,
    max_tokens: LIVE_MAX_OUTPUT_TOKENS,
    stream: false,
  };

  // DeepSeek rejects `stream_options` when `stream` is false.
  delete payload.stream_options;

  return payload;
}

function buildOldBehaviorPayload(capturedPayload, { runId, step, oldPhase }) {
  const cloned = JSON.parse(JSON.stringify(capturedPayload));
  const lastMsg = cloned.messages[cloned.messages.length - 1];
  const dynamicGuidance = lastMsg?.role === 'user' ? String(lastMsg.content ?? '') : '';

  // Remove the trailing user guidance and move dynamic instructions into `system`, matching pre-fix behavior.
  const messagesWithoutTail =
    lastMsg?.role === 'user' && cloned.messages.length > 2 ? cloned.messages.slice(0, -1) : cloned.messages;

  const oldPrefix = `[cache-check:${runId}:old]\n`;
  const systemText = String(messagesWithoutTail[0]?.content ?? '');
  messagesWithoutTail[0] = {
    role: 'system',
    content: `${oldPrefix}${systemText}\n\n<active_agent_loop step="${step}">\n${dynamicGuidance}\n</active_agent_loop>`,
  };

  let filteredTools = cloned.tools ?? [];

  if (oldPhase === 'plan') {
    filteredTools = filteredTools.filter((t) => t?.function?.name === 'agent_plan');
  } else if (oldPhase === 'pre-edit') {
    filteredTools = filteredTools.filter(
      (t) => t?.function?.name !== 'agent_plan' && t?.function?.name !== 'project_run_command',
    );
  } else {
    filteredTools = filteredTools.filter((t) => t?.function?.name !== 'agent_plan');
  }

  return toNonStreamingReplayPayload(cloned, {
    tools: filteredTools,
    tool_choice: step === 1 ? { type: 'function', function: { name: 'agent_plan' } } : 'required',
    messages: messagesWithoutTail,
  });
}

function isExpectedCaptureToolChoiceError(error) {
  if (!error || typeof error !== 'object') {
    return false;
  }

  const name = 'name' in error ? String(error.name) : '';
  const msg = 'message' in error ? String(error.message) : '';

  return (
    name === 'ToolChoiceViolationError' ||
    name === 'AI_ToolChoiceViolationError' ||
    msg.includes('ToolChoiceViolationError')
  );
}

async function defaultViteLoadModules() {
  const { createServer } = await import('vite');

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

  const loggerMod = await vite.ssrLoadModule('/app/utils/logger.ts');
  loggerMod.logger?.setLevel?.('none');

  const [agentLoopMod, streamTextMod, pricingMod] = await Promise.all([
    vite.ssrLoadModule('/app/lib/.server/llm/agent-loop.ts'),
    vite.ssrLoadModule('/app/lib/.server/llm/stream-text.ts'),
    vite.ssrLoadModule('/app/lib/.server/billing/pricing.ts'),
  ]);

  return {
    ...agentLoopMod,
    ...streamTextMod,
    ...pricingMod,
    logger: loggerMod.logger,
    close: () => vite.close(),
  };
}

export async function buildCacheSimulationPayloads(options = {}) {
  const runId = options.runId ?? `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const loaded = options.loadModules ? await options.loadModules() : await defaultViteLoadModules();

  const { buildAgentChatRequestConfig, streamText, estimateProviderTokenCostUsd, logger } = loaded;
  const scenarios = buildRealisticStepScenarios();
  const originalFetch = globalThis.fetch;

  const capturedPayloads = [];

  logger?.setLevel?.('none');

  try {
    const captureEnv = {
      DEEPSEEK_API_KEY: 'sk-capture-only-never-sent',
      ORIX_AUTOPILOT_CLASSIFIER: 'disabled',
      ORIX_DEEPSEEK_THINKING: options.thinkingEnabled ? 'enabled' : 'disabled',
      ...options.serverEnv,
    };

    for (const scenario of scenarios) {
      let capturedBody = null;

      globalThis.fetch = async (_url, init) => {
        capturedBody = JSON.parse(String(init?.body ?? '{}'));
        return makeDummyCaptureSseResponse();
      };

      const config = buildAgentChatRequestConfig({
        messages: scenario.messages,
        chatMode: 'build',
        agentLoopEnabled: true,
        starterBuildActive: true,
        agentLoopActive: true,
        webSearchEnabled: true,
        files: scenario.files,
        maxSteps: 16,
        forceStop: false,
        thinkingEnabled: Boolean(options.thinkingEnabled),
      });

      try {
        const execution = await streamText({
          messages: scenario.messages,
          env: captureEnv,
          files: scenario.files,
          chatMode: 'build',
          agentMode: true,
          userId: 'cache-check-sim',
          endpoint: '/api/chat',
          policyId: 'tier_2',
          tier: 2,
          skipRateLimit: true,
          options: {
            system: config.system,
            tools: config.tools,
            prepareStep: config.prepareStep,
            stopWhen: isStepCount(1),
            onError: () => {
              // Suppress AI SDK default console.error on expected step-1 ToolChoiceViolationError during dummy capture.
            },
          },
        });

        const reader = execution.stream.getReader();

        while (true) {
          const { done } = await reader.read();

          if (done) {
            break;
          }
        }
      } catch (captureError) {
        if (!capturedBody || !isExpectedCaptureToolChoiceError(captureError)) {
          throw captureError;
        }
      }

      if (!capturedBody) {
        throw new Error(`Failed to capture request body for ${scenario.label}`);
      }

      if (options.logCaptureSteps) {
        console.log(`captured step ${scenario.step}`);
      }

      capturedPayloads.push({ scenario, capturedBody });
    }
  } finally {
    logger?.setLevel?.('info');
    globalThis.fetch = originalFetch;

    if (typeof loaded.close === 'function') {
      await loaded.close();
    }
  }

  const stablePrefix = `[cache-check:${runId}:stable]\n`;

  const stableSteps = capturedPayloads.map(({ scenario, capturedBody }) => ({
    step: scenario.step,
    label: scenario.label,
    payload: toNonStreamingReplayPayload(capturedBody, {
      messages: prefixSystemPrompt(capturedBody.messages, stablePrefix),
    }),
  }));

  const oldSteps = capturedPayloads.map(({ scenario, capturedBody }) => ({
    step: scenario.step,
    label: scenario.label,
    payload: buildOldBehaviorPayload(capturedBody, {
      runId,
      step: scenario.step,
      oldPhase: scenario.oldPhase,
    }),
  }));

  const estimateStepTokens = (payload) => {
    const chars = JSON.stringify(payload.tools ?? []).length + JSON.stringify(payload.messages ?? []).length;
    return Math.ceil(chars / 3.5);
  };

  let stableEstimatedInputTokens = 0;
  let oldEstimatedInputTokens = 0;

  for (const s of stableSteps) {
    stableEstimatedInputTokens += estimateStepTokens(s.payload);
  }

  for (const o of oldSteps) {
    oldEstimatedInputTokens += estimateStepTokens(o.payload);
  }

  const estimatedTotalOutputTokens = LIVE_MAX_OUTPUT_TOKENS * (stableSteps.length + oldSteps.length);

  const worstCaseTotalUsd = estimateProviderTokenCostUsd({
    provider: 'deepseek',
    model: 'deepseek-flash',
    inputTokens: stableEstimatedInputTokens + oldEstimatedInputTokens,
    cacheHitTokens: 0,
    cacheMissTokens: stableEstimatedInputTokens + oldEstimatedInputTokens,
    outputTokens: estimatedTotalOutputTokens,
    now: DEEPSEEK_PEAK_TIMESTAMP,
  });

  return {
    runId,
    stableSteps,
    oldSteps,
    estimateProviderTokenCostUsd,
    preflightEstimate: {
      stableEstimatedInputTokens,
      oldEstimatedInputTokens,
      estimatedTotalOutputTokens,
      worstCaseTotalUsd,
      maxAllowedUsd: MAX_ALLOWED_WORST_CASE_USD,
    },
  };
}

export function summarizePassResults(results, estimateProviderTokenCostUsd) {
  const sumAll = results.reduce(
    (acc, row) => ({
      promptTokens: acc.promptTokens + row.promptTokens,
      cacheHitTokens: acc.cacheHitTokens + row.cacheHitTokens,
      cacheMissTokens: acc.cacheMissTokens + row.cacheMissTokens,
      completionTokens: acc.completionTokens + row.completionTokens,
    }),
    { promptTokens: 0, cacheHitTokens: 0, cacheMissTokens: 0, completionTokens: 0 },
  );

  const steps2to8 = results.filter((row) => row.step >= 2);

  const sum2to8 = steps2to8.reduce(
    (acc, row) => ({
      promptTokens: acc.promptTokens + row.promptTokens,
      cacheHitTokens: acc.cacheHitTokens + row.cacheHitTokens,
      cacheMissTokens: acc.cacheMissTokens + row.cacheMissTokens,
    }),
    { promptTokens: 0, cacheHitTokens: 0, cacheMissTokens: 0 },
  );

  const steps2to8HitRatePct =
    sum2to8.promptTokens > 0 ? Number(((sum2to8.cacheHitTokens / sum2to8.promptTokens) * 100).toFixed(2)) : 0;

  const peakCostUsd = estimateProviderTokenCostUsd({
    provider: 'deepseek',
    model: 'deepseek-flash',
    inputTokens: sumAll.promptTokens,
    cacheHitTokens: sumAll.cacheHitTokens,
    cacheMissTokens: sumAll.cacheMissTokens,
    outputTokens: sumAll.completionTokens,
    now: DEEPSEEK_PEAK_TIMESTAMP,
  });

  return {
    totalPromptTokens: sumAll.promptTokens,
    totalCacheHitTokens: sumAll.cacheHitTokens,
    totalCacheMissTokens: sumAll.cacheMissTokens,
    totalCompletionTokens: sumAll.completionTokens,
    steps2to8HitRatePct,
    peakCostUsd,
  };
}

export function summarizePassComparison({ stableResults, oldResults, estimateProviderTokenCostUsd }) {
  const stable = summarizePassResults(stableResults, estimateProviderTokenCostUsd);
  const old = summarizePassResults(oldResults, estimateProviderTokenCostUsd);

  const percentSaved =
    old.peakCostUsd > 0 ? Number((((old.peakCostUsd - stable.peakCostUsd) / old.peakCostUsd) * 100).toFixed(2)) : 0;

  return {
    stable,
    old,
    percentSaved,
  };
}

async function sendDeepSeekChat(apiKey, payload) {
  const response = await fetch(DEEPSEEK_API_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(payload),
  });

  const text = await response.text();

  if (!response.ok) {
    throw new Error(`DeepSeek API returned HTTP ${response.status}: ${text.slice(0, 300)}`);
  }

  const json = JSON.parse(text);
  const usage = json.usage ?? {};
  const promptTokens = Number(usage.prompt_tokens ?? 0);
  const cacheHitTokens = Number(usage.prompt_cache_hit_tokens ?? 0);
  const cacheMissTokens = Number(usage.prompt_cache_miss_tokens ?? Math.max(0, promptTokens - cacheHitTokens));

  return {
    promptTokens,
    cacheHitTokens,
    cacheMissTokens,
    completionTokens: Number(usage.completion_tokens ?? 0),
  };
}

async function runPass(name, steps, apiKey) {
  console.log(`\n=== Pass: ${name} (${steps.length} steps, isolated cache prefix at char 0) ===`);
  console.log(
    `Waiting ~${STEP_DELAY_MS / 1000}s between steps (DeepSeek populates prompt cache asynchronously, best effort).`,
  );

  const results = [];

  for (let i = 0; i < steps.length; i++) {
    const entry = steps[i];

    if (i > 0) {
      await sleep(STEP_DELAY_MS);
    }

    const usage = await sendDeepSeekChat(apiKey, entry.payload);

    const hitRatePct =
      usage.promptTokens > 0 ? `${((usage.cacheHitTokens / usage.promptTokens) * 100).toFixed(1)}%` : '0.0%';

    results.push({ step: entry.step, ...usage });
    console.log(
      `Step ${entry.step} [${entry.label}] -> promptTokens=${usage.promptTokens}, cacheHitTokens=${usage.cacheHitTokens}, cacheMissTokens=${usage.cacheMissTokens}, hitRate=${hitRatePct}`,
    );
  }

  return results;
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

  const simulation = await buildCacheSimulationPayloads({ logCaptureSteps: true });
  const { preflightEstimate, stableSteps, oldSteps, estimateProviderTokenCostUsd } = simulation;

  console.log(
    `Pre-flight estimate (PEAK rates, worst-case 0% hit): ~${preflightEstimate.stableEstimatedInputTokens + preflightEstimate.oldEstimatedInputTokens} input tokens + ${preflightEstimate.estimatedTotalOutputTokens} max output tokens <= $${preflightEstimate.worstCaseTotalUsd.toFixed(4)} USD (budget cap: $${MAX_ALLOWED_WORST_CASE_USD.toFixed(2)}).`,
  );

  if (preflightEstimate.worstCaseTotalUsd >= MAX_ALLOWED_WORST_CASE_USD) {
    throw new Error(
      `Aborted before live calls: worst-case cost estimate $${preflightEstimate.worstCaseTotalUsd.toFixed(4)} exceeds $${MAX_ALLOWED_WORST_CASE_USD.toFixed(2)} limit.`,
    );
  }

  const stableResults = await runPass('stable (production builder)', stableSteps, apiKey);
  const oldResults = await runPass('old (mutated system + filtered tools)', oldSteps, apiKey);

  const comparison = summarizePassComparison({
    stableResults,
    oldResults,
    estimateProviderTokenCostUsd,
  });

  console.log('\n=== Summary (Steps 2-8 Hit Rate & 8-Step Peak USD Cost via pricing.ts) ===');
  console.table([
    {
      pass: 'stable',
      steps2to8HitRate: `${comparison.stable.steps2to8HitRatePct.toFixed(2)}%`,
      totalPromptTokens: comparison.stable.totalPromptTokens,
      totalCacheHitTokens: comparison.stable.totalCacheHitTokens,
      totalCacheMissTokens: comparison.stable.totalCacheMissTokens,
      peakUsdCost: `$${comparison.stable.peakCostUsd.toFixed(6)}`,
    },
    {
      pass: 'old',
      steps2to8HitRate: `${comparison.old.steps2to8HitRatePct.toFixed(2)}%`,
      totalPromptTokens: comparison.old.totalPromptTokens,
      totalCacheHitTokens: comparison.old.totalCacheHitTokens,
      totalCacheMissTokens: comparison.old.totalCacheMissTokens,
      peakUsdCost: `$${comparison.old.peakCostUsd.toFixed(6)}`,
    },
  ]);
  console.log(
    `Estimated 8-step PEAK USD cost: stable=$${comparison.stable.peakCostUsd.toFixed(6)} vs old=$${comparison.old.peakCostUsd.toFixed(6)} (${comparison.percentSaved.toFixed(2)}% saved).`,
  );
}

const isDirectExecution =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectExecution) {
  main().catch((error) => {
    console.error('Cache check failed:', error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
