import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { scanFolder } from '../src/scripts/scanSecrets.js';
import { isEnvFile, scanText } from '../src/scripts/secretScan/rules.js';

// Fake secrets are assembled at runtime, so this file itself passes the scan.
const j = (...parts: string[]) => parts.join('');
const FAKE = {
  aws: j('AK', 'IA', 'Q3EGRIUB2PLX7ZTM'),
  github: j('gh', 'p_', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'),
  llm: j('sk', '-ant-', 'api03-Zx9Yw8Vu7Ts6Rq5Po4Nm'),
  password: j('Tr0ub4', 'dor&3x'),
};
const PROJECT = fileURLToPath(new URL('..', import.meta.url));
const temps: string[] = [];
const tempDir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-')); temps.push(d); return d; };
afterAll(() => temps.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

describe('Secret scan rules', () => {
  it.each([
    ['private-key', 'key.txt', j('-----BEGIN RSA ', 'PRIVATE KEY-----')],
    ['aws-access-key', 'a.ts', `const id = '${FAKE.aws}';`],
    ['github-token', 'ci.sh', `export GH=${FAKE.github}`],
    ['llm-api-key', 'a.py', `client = Client("${FAKE.llm}")`],
    ['azure-storage-key', 'a.txt', j('DefaultEndpointsProtocol=https;AccountName=x;Account', 'Key=', 'q'.repeat(40), '==')],
    ['url-credentials', 'a.ts', j('postgres://iot_app:', FAKE.password, '@db.internal:5432/freezer')],
    ['assigned-secret', 'config.json', j('{ "db_pass', 'word": "', FAKE.password, '" }')],
    ['assigned-secret', '.env', j('PGPASS', 'WORD=', FAKE.password)],
    ['assigned-secret', 'docker-compose.yml', j('      POSTGRES_PASS', 'WORD: ', FAKE.password)],
  ])('%s in %s', (rule, file, text) => {
    const findings = scanText(`first line\n${text}\n`, file);
    expect(findings).toMatchObject([{ rule, line: 2, file }]);
    expect(findings[0].preview).not.toContain(FAKE.password); // masked in the report
  });

  it('ignores placeholders, variables, code and version numbers', () => {
    const clean: [string, string][] = [
      ['.env.example', 'PGPASSWORD=change-me-local-only'],
      ['docker-compose.yml', '      POSTGRES_PASSWORD: ${PGPASSWORD:?set PGPASSWORD in .env}'],
      ['src/config.ts', '  password: string;'],
      ['src/config.ts', "    deviceToken: env('DEVICE_INGEST_TOKEN', ''),"],
      ['tests/x.ts', "const options = { token: 'test-device-key' };"],
      ['package.json', '    "js-tokens": "^9.0.1",'],
      ['README.md', 'Set DEVICE_INGEST_TOKEN=<your-key> before starting.'],
      ['tests/x.ts', 'const body = `token: "${FAKE.github}"`;'],
    ];
    for (const [file, line] of clean) expect(scanText(line, file), `${file}: ${line}`).toEqual([]);
  });

  it('recognises real env files but not the committed template', () => {
    for (const f of ['.env', 'config/.env.local', 'prod.env']) expect(isEnvFile(f), f).toBe(true);
    for (const f of ['.env.example', 'src/config/env.ts', 'docs/env.md']) expect(isEnvFile(f), f).toBe(false);
  });
});

describe('Secret scan of a folder', () => {
  it('outside git: reports a .env file and keys, skips node_modules', () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, '.env'), 'PORT=3000\n');
    fs.writeFileSync(path.join(dir, 'app.js'), `const k = '${FAKE.aws}';\n`);
    fs.mkdirSync(path.join(dir, 'node_modules'));
    fs.writeFileSync(path.join(dir, 'node_modules', 'lib.js'), `const k = '${FAKE.aws}';\n`);

    const { findings } = scanFolder(dir);
    expect(findings.map((f) => `${f.file}:${f.rule}`).sort()).toEqual(['.env:env-file-included', 'app.js:aws-access-key']);
  });

  it('inside git: follows .gitignore, so an ignored .env is not reported', () => {
    const dir = tempDir();
    execFileSync('git', ['init', '-q'], { cwd: dir });
    fs.writeFileSync(path.join(dir, '.gitignore'), '.env\n');
    fs.writeFileSync(path.join(dir, '.env'), j('PGPASS', 'WORD=', FAKE.password, '\n'));
    fs.writeFileSync(path.join(dir, 'notes.md'), `token: "${FAKE.github}"\n`);

    const rules = scanFolder(dir).findings.map((f) => `${f.file}:${f.rule}`);
    expect(rules).toContain('notes.md:github-token');
    expect(rules.some((r) => r.startsWith('.env'))).toBe(false);
  });

  it('finds no secrets in this project (the files that would be committed)', () => {
    const { files, findings } = scanFolder(PROJECT);
    expect(files).toBeGreaterThan(20);
    expect(findings).toEqual([]);
  });
});
