/**
 * Secret patterns for the pre-commit / pre-submission scan (npm run scan:secrets).
 * Well-known token formats are matched exactly; "password = ..." style assignments only when
 * the value is a literal that is not an obvious placeholder.
 */
export interface Finding {
  file: string;
  line: number;
  rule: string;
  preview: string; // masked: never print the secret itself
}

interface Rule {
  id: string;
  pattern: RegExp; // the secret value is capture group 1 when present, else the whole match
  files?: RegExp; // only in these files (default: all)
}

/** Files where KEY=value without quotes is a real value (in code it is a type or an expression). */
const CONFIG_FILES = /(^|\/)(\.env[\w.-]*|[\w.-]+\.(env|ya?ml|properties|ini|conf|cfg|toml)|Dockerfile[\w.-]*)$/;

const KEY_NAME = String.raw`[\w.-]*(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key)[\w-]*`;

const RULES: Rule[] = [
  { id: 'private-key', pattern: /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/ },
  { id: 'aws-access-key', pattern: /\b((?:AKIA|ASIA)[0-9A-Z]{16})\b/ },
  { id: 'github-token', pattern: /\b(gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})\b/ },
  { id: 'slack-token', pattern: /\b(xox[abprs]-[A-Za-z0-9-]{10,})/ },
  { id: 'llm-api-key', pattern: /\b(sk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,})/ },
  { id: 'google-api-key', pattern: /\b(AIza[0-9A-Za-z_-]{35})\b/ },
  { id: 'azure-storage-key', pattern: /AccountKey=([A-Za-z0-9+/=]{20,})/ },
  { id: 'azure-sas-signature', pattern: /[?&]sig=([A-Za-z0-9%+/=]{20,})/ },
  { id: 'jwt', pattern: /\b(eyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{10,})/ },
  { id: 'url-credentials', pattern: /\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/'"]+:([^\s@/'"]+)@/i },
  // a quoted literal assigned to a secret-sounding name, in any file (JSON, code, shell)
  { id: 'assigned-secret', pattern: new RegExp(String.raw`${KEY_NAME}['"]?\s*[:=]\s*['"\`]([^'"\`\s]{6,})['"\`]`, 'i') },
  // an unquoted value in .env-style, YAML and similar config files
  { id: 'assigned-secret', files: CONFIG_FILES, pattern: new RegExp(String.raw`^\s*${KEY_NAME}\s*[:=]\s*([^\s'"#\`{][^\s#]{5,})\s*(?:#.*)?$`, 'i') },
];

/** Values that are obviously not real: variables, templates, examples and the test-only keys. */
const PLACEHOLDER = /^(?:\$\{[^}]*\}|\$\w+|<[^>]*>|%[\w]+%|\{\{.*\}\}|(?:change-?me|example|placeholder|dummy|your|replace|redacted|xxx|\*\*\*)\S*|test-[\w-]*|smoke-key|sim-key)$/i;

/** A dependency version ("js-tokens": "^9.0.1"), not a token. */
const VERSION = /^[\^~>=<]*\d+\.\d+[\w.+-]*$/;

/** Also skips plain code references such as `env('DEVICE_INGEST_TOKEN')` or `config.deviceToken`. */
const CODE_REFERENCE = /^(?:[A-Z][A-Z0-9_]*|[a-z][\w]*(?:\.[\w]+)+|[a-z][a-zA-Z0-9]*)$/;

const mask = (value: string) => `${value.slice(0, 4)}${'*'.repeat(Math.min(12, Math.max(4, value.length - 4)))}`;

export function scanText(text: string, file: string): Finding[] {
  const findings: Finding[] = [];
  text.split(/\r?\n/).forEach((lineText, index) => {
    if (lineText.length > 4000) return; // minified or generated line: not a config value
    const seen = new Set<string>();
    for (const rule of RULES) {
      if (rule.files && !rule.files.test(file)) continue;
      const match = rule.pattern.exec(lineText);
      if (!match) continue;
      const value = match[1] ?? match[0];
      if (rule.id === 'assigned-secret' || rule.id === 'url-credentials') {
        if (PLACEHOLDER.test(value) || CODE_REFERENCE.test(value) || VERSION.test(value)) continue;
      }
      if (seen.has(rule.id)) continue;
      seen.add(rule.id);
      findings.push({ file, line: index + 1, rule: rule.id, preview: mask(value) });
    }
  });
  return findings;
}

/** A real environment file (.env, .env.local, prod.env), but not the committed template. */
export const isEnvFile = (name: string) => /(^|\/)(\.env(\.[\w-]+)?|[\w-]+\.env)$/.test(name) && !/\.(example|sample|template)$/.test(name);
