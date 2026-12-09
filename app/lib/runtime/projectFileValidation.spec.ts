import { describe, expect, it } from 'vitest';
import { getFileRevision, validateProjectSource } from './projectFileValidation';

const misplacedMap = `export const App = () => (
  <ul>
    {[[1, 'Work']] as const}.map(
      ([id, label]) => <li key={id}>{label}</li>
    )}
  </ul>
);
`;

const fixedMap = misplacedMap.replace("{[[1, 'Work']] as const}", "{([[1, 'Work']] as const)");

describe('project source validation', () => {
  it('returns stable revisions that change with even a line-ending edit', async () => {
    const revision = await getFileRevision('hello\n');
    expect(await getFileRevision('hello\n')).toBe(revision);
    expect(await getFileRevision('hello\r\n')).not.toBe(revision);
  });

  it.each([
    ['App.tsx', "import React from 'react'\nexport default function App() { return <main>Hello</main> }\n"],
    ['main.mts', 'export const count: number = 1;'],
    ['main.jsx', 'export const App = () => <main>Hello</main>;'],
    ['main.cjs', 'module.exports = { value: 1 };'],
  ])('accepts valid %s without changing supplied content', async (filePath, content) => {
    await expect(validateProjectSource(filePath, content)).resolves.toEqual({ content });
  });

  it('saves flattened JS/TS files and returns a validation warning instead of aborting', async () => {
    const flattened = "import { ArrowRight } from 'lucide-react' function App() {}";
    await expect(validateProjectSource('src/App.tsx', flattened)).resolves.toMatchObject({
      content: flattened,
      validationWarning: expect.stringMatching(/one line.*smaller complete modules/),
    });
  });

  it('returns a validation warning for incomplete JSX while allowing non-JS/JSON files to use their own syntax', async () => {
    await expect(validateProjectSource('App.tsx', 'export const App = () => <main>')).resolves.toMatchObject({
      content: 'export const App = () => <main>',
      validationWarning: expect.stringContaining('Syntax warning'),
    });
    await expect(validateProjectSource('page.md', '<main>')).resolves.toEqual({ content: '<main>' });
  });

  it.each(['\n', '\r\n'])('fixes the misplaced JSX map brace while preserving %j line endings', async (newline) => {
    const source = misplacedMap.replace(/\n/g, newline);
    await expect(validateProjectSource('PomodoroTimer.tsx', source, { repairJsxMap: true })).resolves.toEqual({
      content: fixedMap.replace(/\n/g, newline),
      sourceRepair: expect.stringContaining('.map()'),
    });
  });

  it('provides a focused warning when validation does not allow automatic edits', async () => {
    await expect(validateProjectSource('PomodoroTimer.tsx', misplacedMap)).resolves.toMatchObject({
      content: misplacedMap,
      validationWarning: expect.stringContaining('Keep the whole .map()'),
    });
  });

  it('saves and warns when a separate syntax error remains after JSX map correction', async () => {
    const broken = `${misplacedMap}\nexport const broken =`;
    await expect(validateProjectSource('PomodoroTimer.tsx', broken, { repairJsxMap: true })).resolves.toMatchObject({
      content: broken,
      validationWarning: expect.stringContaining('Syntax warning'),
    });
  });

  it('strictly rejects invalid package.json without saving', async () => {
    await expect(
      validateProjectSource('package.json', '{\n  "name": "app",\n  "scripts": {\n    "dev": "vite",\n  }\n}'),
    ).rejects.toThrow(/File was not saved/);

    await expect(validateProjectSource('packages/web/package.json', '{ invalid')).rejects.toThrow(/File was not saved/);

    const validPkg = '{\n  "name": "app",\n  "version": "1.0.0"\n}\n';
    await expect(validateProjectSource('package.json', validPkg)).resolves.toEqual({ content: validPkg });
  });

  it('accepts tsconfig.json and other .json files with comments and trailing commas, and rejects truly invalid JSON', async () => {
    const tsconfig = `{
      // TypeScript project config
      "compilerOptions": {
        "target": "ES2022",
        "paths": {
          "@/*": ["./src/*"], // trailing comma
        },
        /* block comment with https://example.com/path */
        "strict": true,
      },
    }`;
    await expect(validateProjectSource('tsconfig.json', tsconfig)).resolves.toEqual({ content: tsconfig });

    const eslintrc = `{
      // trailing comment
      "extends": ["eslint:recommended"],
    }`;
    await expect(validateProjectSource('.eslintrc.json', eslintrc)).resolves.toEqual({ content: eslintrc });

    await expect(validateProjectSource('tsconfig.json', '{ "compilerOptions": ')).rejects.toThrow(/File was not saved/);
  });
});
