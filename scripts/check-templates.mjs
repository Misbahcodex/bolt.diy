import path from 'node:path';
import { createServer } from 'vite';

function formatBytes(bytes) {
  if (bytes < 1024) {
    return `${bytes} B`;
  }

  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }

  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatSkippedFiles(skippedFiles) {
  if (!skippedFiles || skippedFiles.length === 0) {
    return 'none';
  }

  return skippedFiles.map((entry) => `${entry.path} (${entry.reason})`).join(', ');
}

async function main() {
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

  const originalWarn = console.warn;

  try {
    const [{ STARTER_TEMPLATES }, { loadGitHubTemplateArchive }] = await Promise.all([
      vite.ssrLoadModule('/app/utils/constants.ts'),
      vite.ssrLoadModule('/app/routes/api.github-template.ts'),
    ]);

    const githubToken = process.env.GITHUB_TOKEN || process.env.VITE_GITHUB_ACCESS_TOKEN;
    const rows = [];
    let failedCount = 0;

    // Suppress internal loader warnings so table output stays clean; skipped files are reported in the table.
    console.warn = () => undefined;

    for (const template of STARTER_TEMPLATES) {
      try {
        const result = await loadGitHubTemplateArchive(template.githubRepo, githubToken);
        const hasRootPackageJson = result.files.some((file) => file.path === 'package.json');

        rows.push({
          name: template.name,
          repo: template.githubRepo,
          httpResult: `HTTP ${result.httpStatus}`,
          fileCount: result.files.length,
          totalBytes: `${result.totalBytes} (${formatBytes(result.totalBytes)})`,
          hasRootPackageJson: hasRootPackageJson ? 'yes' : 'no',
          skippedFiles: formatSkippedFiles(result.skippedFiles),
          error: null,
        });
      } catch (error) {
        failedCount += 1;
        const httpStatus = error && typeof error === 'object' && 'httpStatus' in error ? error.httpStatus : undefined;
        const message = error instanceof Error ? error.message : String(error);

        rows.push({
          name: template.name,
          repo: template.githubRepo,
          httpResult: httpStatus ? `HTTP ${httpStatus}` : 'ERROR',
          fileCount: 0,
          totalBytes: '0 B',
          hasRootPackageJson: 'no',
          skippedFiles: 'n/a',
          error: message,
        });
      }
    }

    console.warn = originalWarn;

    console.log('\nStarter Template Archive Check');
    console.log(`Checked ${STARTER_TEMPLATES.length} templates from STARTER_TEMPLATES\n`);

    const header = [
      'Template',
      'Repo',
      'HTTP Result',
      'Files',
      'Total Bytes',
      'Root package.json',
      'Skipped Files (binary/oversized)',
    ];
    const tableRows = rows.map((row) => [
      row.name,
      row.repo,
      row.error ? `${row.httpResult} (${row.error})` : row.httpResult,
      String(row.fileCount),
      row.totalBytes,
      row.hasRootPackageJson,
      row.skippedFiles,
    ]);

    const widths = header.map((col, idx) =>
      Math.max(col.length, ...tableRows.map((row) => row[idx].length)),
    );

    const formatRow = (cols) => cols.map((col, idx) => col.padEnd(widths[idx])).join(' | ');
    console.log(formatRow(header));
    console.log(widths.map((w) => '-'.repeat(w)).join('-|-'));

    for (const row of tableRows) {
      console.log(formatRow(row));
    }

    console.log(`\nSummary: ${rows.length - failedCount}/${rows.length} passed, ${failedCount} failed.`);

    if (failedCount > 0) {
      process.exitCode = 1;
    }
  } finally {
    console.warn = originalWarn;
    await vite.close();
  }
}

main().catch((error) => {
  console.error('Fatal error checking templates:', error);
  process.exit(1);
});
