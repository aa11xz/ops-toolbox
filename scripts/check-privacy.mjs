import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  '.vite',
  '__pycache__',
  '.pytest_cache',
]);

// Generated runtime build-staging paths (gitignored, fetched at CI build time)
const GENERATED_STAGING_PREFIXES = [
  path.join('apps', 'web', 'public', 'models'),
  path.join('apps', 'web', 'public', 'wasm'),
];

const FORBIDDEN_EXTENSIONS = new Set([
  '.xlsx',
  '.xls',
  '.pdiparams',
  '.pdmodel',
  '.onnx',
]);

const MAX_BINARY_BYTES = 5 * 1024 * 1024; // 5 MB

const TEXT_EXTENSIONS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs',
  '.json', '.md', '.html', '.css', '.yml', '.yaml',
  '.py', '.txt', '.bat', '.svg',
]);

// Generic regex patterns to prevent accidental leaks of personal paths, chat logs, or real phone numbers
const FORBIDDEN_PATTERNS = [
  { name: 'Windows personal user path', regex: /[A-Za-z]:\\Users\\[^\\\s"']+/g },
  { name: 'Chat client archive path', regex: new RegExp('Wechat' + '_docu' + 'ment', 'gi') },
  { name: 'Chat account id', regex: new RegExp('wx' + 'id_[A-Za-z0-9_]+', 'g') },
  { name: 'Local conda path', regex: new RegExp('[A-Za-z]:\\\\mini' + 'conda\\d*', 'gi') },
  {
    name: 'Unmasked 11-digit mainland mobile number',
    regex: /(?<!\d)1[3-9]\d{9}(?!\d)/g,
    allowMatch: (m) => m.startsWith('1380000') || m.startsWith('1390000'),
  },
];

const violations = [];

function walk(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    const rel = path.relative(ROOT, full);
    if (rel === path.join('scripts', 'check-privacy.mjs')) continue;
    if (
      GENERATED_STAGING_PREFIXES.some(
        (prefix) => rel === prefix || rel.startsWith(`${prefix}${path.sep}`),
      )
    ) {
      continue;
    }

    if (entry.isDirectory()) {
      walk(full);
      continue;
    }

    const ext = path.extname(entry.name).toLowerCase();
    if (FORBIDDEN_EXTENSIONS.has(ext)) {
      violations.push(`${rel}: forbidden binary/data extension (${ext})`);
      continue;
    }

    const stat = fs.statSync(full);
    if (stat.size > MAX_BINARY_BYTES) {
      violations.push(`${rel}: file exceeds 5MB limit (${(stat.size / 1024 / 1024).toFixed(2)} MB)`);
    }

    if (!TEXT_EXTENSIONS.has(ext) && entry.name !== '.gitignore') {
      continue;
    }

    const content = fs.readFileSync(full, 'utf8');
    for (const rule of FORBIDDEN_PATTERNS) {
      rule.regex.lastIndex = 0;
      let match;
      while ((match = rule.regex.exec(content)) !== null) {
        if (rule.allowMatch && rule.allowMatch(match[0])) continue;
        violations.push(`${rel}: matched ${rule.name} -> "${match[0]}"`);
      }
    }
  }
}

walk(ROOT);

// Ensure generated model/wasm staging directories are NEVER git-tracked
try {
  const tracked = execSync('git ls-files apps/web/public/models apps/web/public/wasm', {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
  if (tracked) {
    for (const line of tracked.split(/\r?\n/)) {
      if (line.trim()) {
        violations.push(`${line.trim()}: generated model/wasm asset must NOT be committed to Git`);
      }
    }
  }
} catch {
  // git may not be available in non-git environments
}

if (violations.length > 0) {
  console.error('[check-privacy] FAILED with violations:');
  for (const v of violations) {
    console.error(`  - ${v}`);
  }
  process.exit(1);
} else {
  console.log('[check-privacy] PASSED: zero forbidden files, oversized assets, or private leaks found.');
}
