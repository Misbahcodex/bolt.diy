import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const MIGRATIONS_DIR = path.resolve(process.cwd(), 'supabase/migrations');

interface ExtractedFunction {
  name: string;
  rawParams: string;
  normalizedParamTypes: string[];
  language: string;
  dollarTag: string;
  body: string;
  startLine: number;
}

/**
 * Strips SQL comments (`-- ...` and `/* ... *\/`), single-quoted string literals
 * (`'...'` with `''` escapes, plus `E'...'`), and double-quoted identifiers (`"..."`),
 * replacing removed spans with spaces/newlines to preserve line numbers cleanly.
 */
function stripCommentsStringsAndQuotedIds(sql: string): string {
  let out = '';
  let i = 0;

  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];

    // Single-line comment
    if (ch === '-' && next === '-') {
      while (i < sql.length && sql[i] !== '\n') {
        out += ' ';
        i++;
      }

      continue;
    }

    // Block comment (supports nesting)
    if (ch === '/' && next === '*') {
      let depth = 1;
      out += '  ';
      i += 2;

      while (i < sql.length && depth > 0) {
        if (sql[i] === '/' && sql[i + 1] === '*') {
          depth++;
          out += '  ';
          i += 2;
        } else if (sql[i] === '*' && sql[i + 1] === '/') {
          depth--;
          out += '  ';
          i += 2;
        } else {
          out += sql[i] === '\n' ? '\n' : ' ';
          i++;
        }
      }

      continue;
    }

    // E'...' or '...' string literal
    if ((ch === 'E' || ch === 'e') && next === "'" && (i === 0 || !/[A-Za-z0-9_$]/.test(sql[i - 1]))) {
      out += '  ';
      i += 2;

      while (i < sql.length) {
        if (sql[i] === '\\' && i + 1 < sql.length) {
          out += sql[i + 1] === '\n' ? '\n ' : '  ';
          i += 2;
        } else if (sql[i] === "'" && sql[i + 1] === "'") {
          out += '  ';
          i += 2;
        } else if (sql[i] === "'") {
          out += ' ';
          i++;
          break;
        } else {
          out += sql[i] === '\n' ? '\n' : ' ';
          i++;
        }
      }

      continue;
    }

    if (ch === "'") {
      out += ' ';
      i++;

      while (i < sql.length) {
        if (sql[i] === "'" && sql[i + 1] === "'") {
          out += '  ';
          i += 2;
        } else if (sql[i] === "'") {
          out += ' ';
          i++;
          break;
        } else {
          out += sql[i] === '\n' ? '\n' : ' ';
          i++;
        }
      }

      continue;
    }

    // Double-quoted identifier
    if (ch === '"') {
      out += ' ';
      i++;

      while (i < sql.length) {
        if (sql[i] === '"' && sql[i + 1] === '"') {
          out += '  ';
          i += 2;
        } else if (sql[i] === '"') {
          out += ' ';
          i++;
          break;
        } else {
          out += sql[i] === '\n' ? '\n' : ' ';
          i++;
        }
      }

      continue;
    }

    out += ch;
    i++;
  }

  return out;
}

function normalizeSqlType(typeSpec: string): string {
  let clean = typeSpec
    .replace(/\bDEFAULT\b[\s\S]*$/i, '')
    .replace(/\(\s*\d+(?:\s*,\s*\d+)?\s*\)/g, '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');

  clean = clean.replace(/^(IN|OUT|INOUT|VARIADIC)\s+/i, '');

  // Strip parameter name when present (e.g. `p_key TEXT` -> `TEXT`, `TIMESTAMPTZ` -> `TIMESTAMPTZ`)
  const parts = clean.split(' ');

  if (parts.length >= 2) {
    const multiWordTypes = [
      'DOUBLE PRECISION',
      'CHARACTER VARYING',
      'TIMESTAMP WITH TIME ZONE',
      'TIMESTAMP WITHOUT TIME ZONE',
      'TIME WITH TIME ZONE',
      'TIME WITHOUT TIME ZONE',
    ];

    const lastTwo = parts.slice(-2).join(' ');
    const lastFour = parts.slice(-4).join(' ');

    if (multiWordTypes.includes(lastFour)) {
      clean = lastFour;
    } else if (multiWordTypes.includes(lastTwo)) {
      clean = lastTwo;
    } else {
      clean = parts[parts.length - 1];
    }
  }

  const aliases: Record<string, string> = {
    INT: 'INTEGER',
    INT4: 'INTEGER',
    INT8: 'BIGINT',
    INT2: 'SMALLINT',
    BOOL: 'BOOLEAN',
    TIMESTAMPTZ: 'TIMESTAMP WITH TIME ZONE',
    VARCHAR: 'CHARACTER VARYING',
    'PG_CATALOG.JSONB': 'JSONB',
  };

  return aliases[clean] ?? clean;
}

function splitTopLevelParams(rawParams: string): string[] {
  const trimmed = rawParams.trim();

  if (!trimmed) {
    return [];
  }

  const parts: string[] = [];

  let current = '';
  let parenDepth = 0;
  let inSingleQuote = false;

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];

    if (ch === "'" && trimmed[i + 1] === "'") {
      current += "''";
      i++;
      continue;
    }

    if (ch === "'") {
      inSingleQuote = !inSingleQuote;
      current += ch;
      continue;
    }

    if (!inSingleQuote) {
      if (ch === '(') {
        parenDepth++;
      } else if (ch === ')') {
        parenDepth--;
      } else if (ch === ',' && parenDepth === 0) {
        parts.push(current.trim());
        current = '';
        continue;
      }
    }

    current += ch;
  }

  if (current.trim()) {
    parts.push(current.trim());
  }

  return parts;
}

function findMatchingParen(source: string, openIndex: number): number {
  let depth = 0;
  let inSingle = false;

  for (let i = openIndex; i < source.length; i++) {
    const ch = source[i];

    if (ch === "'" && source[i + 1] === "'") {
      i++;
      continue;
    }

    if (ch === "'") {
      inSingle = !inSingle;
      continue;
    }

    if (!inSingle) {
      if (ch === '(') {
        depth++;
      } else if (ch === ')') {
        depth--;

        if (depth === 0) {
          return i;
        }
      }
    }
  }

  return -1;
}

export function extractFunctionsFromMigration(sql: string): {
  functions: ExtractedFunction[];
  unclosedDollarTag: string | null;
} {
  const functions: ExtractedFunction[] = [];
  const createFnRegex = /\bCREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+([A-Za-z0-9_."]+)\s*\(/gi;

  let match: RegExpExecArray | null;

  while ((match = createFnRegex.exec(sql)) !== null) {
    const fnName = match[1].replace(/"/g, '').toLowerCase();
    const openParenIdx = match.index + match[0].length - 1;
    const closeParenIdx = findMatchingParen(sql, openParenIdx);

    if (closeParenIdx < 0) {
      continue;
    }

    const rawParams = sql.slice(openParenIdx + 1, closeParenIdx);
    const afterParams = sql.slice(closeParenIdx + 1);
    const asMatch = /\bAS\s+(\$[A-Za-z0-9_]*\$)/i.exec(afterParams);

    if (!asMatch) {
      continue;
    }

    const headerChunk = afterParams.slice(0, asMatch.index);
    const langMatch = /\bLANGUAGE\s+([A-Za-z0-9_]+)/i.exec(headerChunk);
    const language = (langMatch?.[1] ?? 'sql').toLowerCase();
    const dollarTag = asMatch[1];

    const bodyStart = closeParenIdx + 1 + asMatch.index + asMatch[0].length;
    const closeTagIdx = sql.indexOf(dollarTag, bodyStart);

    if (closeTagIdx < 0) {
      return { functions, unclosedDollarTag: dollarTag };
    }

    const body = sql.slice(bodyStart, closeTagIdx);
    const startLine = sql.slice(0, match.index).split('\n').length;
    const normalizedParamTypes = splitTopLevelParams(rawParams).map(normalizeSqlType);

    functions.push({
      name: fnName,
      rawParams,
      normalizedParamTypes,
      language,
      dollarTag,
      body,
      startLine,
    });
  }

  return { functions, unclosedDollarTag: null };
}

const SCHEMA_QUALIFIED_SQL_SYNTAX_REGEX =
  /\b(?:pg_catalog|public)\s*\.\s*(coalesce|extract|nullif|greatest|least|substring|position|overlay|trim)\s*\(/gi;

export function findSchemaQualifiedSqlSyntaxConstructs(sql: string): Array<{ line: number; text: string }> {
  const stripped = stripCommentsStringsAndQuotedIds(sql);
  const findings: Array<{ line: number; text: string }> = [];

  let match: RegExpExecArray | null;
  SCHEMA_QUALIFIED_SQL_SYNTAX_REGEX.lastIndex = 0;

  while ((match = SCHEMA_QUALIFIED_SQL_SYNTAX_REGEX.exec(stripped)) !== null) {
    const line = stripped.slice(0, match.index).split('\n').length;
    findings.push({ line, text: match[0].replace(/\s+/g, '') });
  }

  return findings;
}

export function validatePlPgSqlBlockBalance(body: string): string[] {
  const errors: string[] = [];
  const stripped = stripCommentsStringsAndQuotedIds(body);

  // Reject schema-qualified EXTRACT(... FROM ...) which fails on PostgreSQL with SQLSTATE 42601 near FROM
  if (/\bpg_catalog\.extract\s*\([^)]*\bFROM\b/i.test(stripped)) {
    errors.push(
      'Invalid syntax `pg_catalog.extract(... FROM ...)`: PostgreSQL requires unprefixed `EXTRACT(field FROM source)` or `pg_catalog.date_part(...)`.',
    );
  }

  const stack: Array<{ kind: 'IF' | 'BEGIN' | 'CASE' | 'LOOP'; line: number }> = [];

  const tokenRegex =
    /\bEND\s+IF\b|\bEND\s+LOOP\b|\bIF\s+(?:NOT\s+)?EXISTS\b|\bBEGIN\s+(?:TRANSACTION|WORK)\b|\b(?:BEGIN|CASE|IF|THEN|LOOP|END)\b|;/gi;

  let m: RegExpExecArray | null;
  let pendingIfStatement: { line: number; seenThen: boolean } | null = null;

  while ((m = tokenRegex.exec(stripped)) !== null) {
    const raw = m[0].replace(/\s+/g, ' ').toUpperCase();
    const line = stripped.slice(0, m.index).split('\n').length;

    if (raw === 'IF EXISTS' || raw === 'IF NOT EXISTS' || raw === 'BEGIN TRANSACTION' || raw === 'BEGIN WORK') {
      continue;
    }

    if (raw === ';') {
      pendingIfStatement = null;
      continue;
    }

    if (raw === 'END IF') {
      pendingIfStatement = null;

      const top = stack.pop();

      if (!top || top.kind !== 'IF') {
        errors.push(`Unmatched END IF at body line ${line} (stack top: ${top?.kind ?? 'empty'})`);
      }

      continue;
    }

    if (raw === 'END LOOP') {
      const top = stack.pop();

      if (!top || top.kind !== 'LOOP') {
        errors.push(`Unmatched END LOOP at body line ${line} (stack top: ${top?.kind ?? 'empty'})`);
      }

      continue;
    }

    if (raw === 'IF') {
      pendingIfStatement = { line, seenThen: false };
      continue;
    }

    if (raw === 'THEN') {
      if (pendingIfStatement && !pendingIfStatement.seenThen) {
        stack.push({ kind: 'IF', line: pendingIfStatement.line });
        pendingIfStatement.seenThen = true;
      }

      continue;
    }

    if (raw === 'LOOP') {
      stack.push({ kind: 'LOOP', line });
      continue;
    }

    if (raw === 'CASE') {
      stack.push({ kind: 'CASE', line });
      continue;
    }

    if (raw === 'BEGIN') {
      stack.push({ kind: 'BEGIN', line });
      continue;
    }

    if (raw === 'END') {
      const top = stack.pop();

      if (!top || (top.kind !== 'BEGIN' && top.kind !== 'CASE')) {
        errors.push(`Unmatched END at body line ${line} (stack top: ${top?.kind ?? 'empty'})`);
      }
    }
  }

  for (const unclosed of stack) {
    errors.push(`Unclosed ${unclosed.kind} opened at body line ${unclosed.line}`);
  }

  return errors;
}

describe('Supabase migrations static PL/pgSQL & privilege integrity checks', () => {
  const migrationFiles = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((file) => file.endsWith('.sql'))
    .sort();

  it('catches unbalanced IF blocks and pg_catalog.extract(... FROM ...) bugs', () => {
    const missingEndIf = `
      BEGIN
        IF v_claims IS NULL THEN
          RAISE EXCEPTION 'bad';
      END;
    `;
    expect(
      validatePlPgSqlBlockBalance(missingEndIf).some((e) => e.includes('Unmatched END') || e.includes('Unclosed IF')),
    ).toBe(true);

    const badExtract = `
      BEGIN
        v_epoch := pg_catalog.floor(pg_catalog.extract(epoch FROM v_now))::BIGINT;
      END;
    `;
    expect(validatePlPgSqlBlockBalance(badExtract).some((e) => e.includes('pg_catalog.extract'))).toBe(true);
  });

  it('every migration file has matched dollar quotes, balanced PL/pgSQL blocks, and matching GRANT/REVOKE signatures', () => {
    expect(migrationFiles.length).toBeGreaterThan(0);

    const definedFunctions = new Map<string, string[][]>();

    for (const file of migrationFiles) {
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
      const { functions, unclosedDollarTag } = extractFunctionsFromMigration(sql);

      expect(unclosedDollarTag, `${file}: unclosed dollar quote tag ${unclosedDollarTag}`).toBeNull();

      for (const fn of functions) {
        const list = definedFunctions.get(fn.name) ?? [];
        list.push(fn.normalizedParamTypes);
        definedFunctions.set(fn.name, list);

        if (fn.language === 'plpgsql') {
          const issues = validatePlPgSqlBlockBalance(fn.body);
          expect(issues, `${file} (${fn.name} @ line ${fn.startLine}): ${issues.join('; ')}`).toEqual([]);
        }
      }

      // Check top-level SQL ends with a semicolon and GRANT/REVOKE ... ON FUNCTION signatures match CREATE FUNCTION
      const strippedSql = stripCommentsStringsAndQuotedIds(sql);
      expect(strippedSql.trim().endsWith(';'), `${file}: must terminate cleanly with a semicolon`).toBe(true);

      const privRegex = /\b(?:GRANT|REVOKE)\b[\s\S]{0,120}?\bON\s+FUNCTION\s+([A-Za-z0-9_."]+)\s*\(([^)]*)\)/gi;

      let privMatch: RegExpExecArray | null;

      while ((privMatch = privRegex.exec(strippedSql)) !== null) {
        const targetName = privMatch[1].replace(/"/g, '').toLowerCase();
        const sigTypes = splitTopLevelParams(privMatch[2]).map(normalizeSqlType);
        const candidates = definedFunctions.get(targetName) ?? [];

        expect(
          candidates.some(
            (candidate) => candidate.length === sigTypes.length && candidate.every((t, idx) => t === sigTypes[idx]),
          ),
          `${file}: GRANT/REVOKE signature ${targetName}(${sigTypes.join(', ')}) does not match any CREATE FUNCTION`,
        ).toBe(true);
      }
    }
  });

  it('forbids schema-qualified SQL-syntax constructs across all migrations', () => {
    const sampleBadSql = `
      SELECT pg_catalog.coalesce(a, b), public.nullif(c, ''), pg_catalog.trim(x),
             pg_catalog.greatest(1, 2), public.least(1, 2), pg_catalog.substring(y, 1, 2),
             pg_catalog.position('a' IN y), pg_catalog.overlay(y PLACING 'b' FROM 1 FOR 1),
             pg_catalog.extract(epoch FROM now());
    `;
    expect(findSchemaQualifiedSqlSyntaxConstructs(sampleBadSql)).toHaveLength(9);

    for (const file of migrationFiles) {
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
      const violations = findSchemaQualifiedSqlSyntaxConstructs(sql);

      expect(
        violations,
        `${file}: schema-qualified SQL-syntax constructs found: ${violations.map((v) => `line ${v.line}: ${v.text}`).join(', ')}`,
      ).toEqual([]);
    }
  });
});
