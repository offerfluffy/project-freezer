import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', 'coverage']);
const MAX_BYTES = 2 * 1024 * 1024;

/**
 * The files that would be committed or handed in, relative to root.
 * Inside a git work tree: tracked + untracked-but-not-ignored (`git ls-files`), so .gitignore applies.
 * Elsewhere (e.g. an unpacked submission folder): every file except dependency and build folders.
 */
export function listFiles(root: string): string[] {
  try {
    const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    });
    return out.split('\0').filter((f) => f && fs.existsSync(path.join(root, f)));
  } catch {
    return walk(root, '');
  }
}

function walk(root: string, dir: string): string[] {
  const files: string[] = [];
  for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) files.push(...walk(root, rel));
    } else if (entry.isFile()) {
      files.push(rel);
    }
  }
  return files;
}

/** File text, or null for binaries (a NUL byte in the first 8 KB) and very large files. */
export function readText(file: string): string | null {
  const stat = fs.statSync(file);
  if (stat.size > MAX_BYTES) return null;
  const buffer = fs.readFileSync(file);
  if (buffer.subarray(0, 8192).includes(0)) return null;
  return buffer.toString('utf8');
}
