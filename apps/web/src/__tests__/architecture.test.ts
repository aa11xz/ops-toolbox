import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.join(SRC_ROOT, 'tools');
const PLATFORM_ROOT = path.join(SRC_ROOT, 'platform');

function collectTsFiles(dir: string): string[] {
  const result: string[] = [];
  if (!fs.existsSync(dir)) return result;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      result.push(...collectTsFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      result.push(full);
    }
  }
  return result;
}

function extractImportSpecifiers(code: string): string[] {
  const specs: string[] = [];
  const re = /(?:import|export)\s+(?:type\s+)?(?:[^'"`]*?\s+from\s+)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(code)) !== null) {
    specs.push(m[1] || m[2]);
  }
  return specs;
}

describe('Architecture Boundary Invariants', () => {
  const toolDirs = fs
    .readdirSync(TOOLS_ROOT, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name);

  it('prevents cross-plugin imports between tools/<A> and tools/<B>', () => {
    for (const toolId of toolDirs) {
      const files = collectTsFiles(path.join(TOOLS_ROOT, toolId));
      for (const file of files) {
        const code = fs.readFileSync(file, 'utf8');
        const specs = extractImportSpecifiers(code);
        for (const spec of specs) {
          if (!spec.startsWith('.')) continue;
          const resolved = path.resolve(path.dirname(file), spec);
          const relToTools = path.relative(TOOLS_ROOT, resolved);
          if (!relToTools.startsWith('..') && !path.isAbsolute(relToTools)) {
            const targetTool = relToTools.split(path.sep)[0];
            expect(
              targetTool,
              `Cross-plugin import forbidden: ${path.relative(SRC_ROOT, file)} -> ${spec}`,
            ).toBe(toolId);
          }
        }
      }
    }
  });

  it('prevents tools/*/core/ from importing React or accessing DOM APIs', () => {
    for (const toolId of toolDirs) {
      const coreDir = path.join(TOOLS_ROOT, toolId, 'core');
      const files = collectTsFiles(coreDir);
      for (const file of files) {
        const code = fs.readFileSync(file, 'utf8');
        const specs = extractImportSpecifiers(code);
        for (const spec of specs) {
          expect(spec).not.toMatch(/^react(-dom)?$/);
        }
        expect(code, `DOM window forbidden in ${file}`).not.toMatch(/\bwindow\./);
        expect(code, `DOM document forbidden in ${file}`).not.toMatch(/\bdocument\./);
      }
    }
  });

  it('prevents platform/ from importing concrete tools/* outside platform/registry/index.ts', () => {
    const allowedRegistryFile = path.join(PLATFORM_ROOT, 'registry', 'index.ts');
    const files = collectTsFiles(PLATFORM_ROOT);
    for (const file of files) {
      if (path.resolve(file) === path.resolve(allowedRegistryFile)) continue;
      const code = fs.readFileSync(file, 'utf8');
      const specs = extractImportSpecifiers(code);
      for (const spec of specs) {
        if (!spec.startsWith('.')) continue;
        const resolved = path.resolve(path.dirname(file), spec);
        const relToTools = path.relative(TOOLS_ROOT, resolved);
        const pointsInsideTools =
          !relToTools.startsWith('..') && !path.isAbsolute(relToTools);
        expect(
          pointsInsideTools,
          `Platform layer must not import tool module: ${path.relative(SRC_ROOT, file)} -> ${spec}`,
        ).toBe(false);
      }
    }
  });
});
