import { LanguageDescription, LanguageSupport, StreamLanguage, Language } from '@codemirror/language';
import { javascript } from '@codemirror/lang-javascript';
import { python } from '@codemirror/lang-python';
import { css } from '@codemirror/lang-css';
import { html } from '@codemirror/lang-html';
import { json } from '@codemirror/lang-json';
import { sql } from '@codemirror/lang-sql';
import { yaml } from '@codemirror/lang-yaml';
import { shell } from '@codemirror/legacy-modes/mode/shell';
import { powerShell } from '@codemirror/legacy-modes/mode/powershell';

const shellLang = StreamLanguage.define(shell);
const psLang = StreamLanguage.define(powerShell);

const defs: [string, string[], () => LanguageSupport | Language][] = [
  ['JavaScript', ['js', 'javascript', 'mjs', 'cjs', 'node'], () => javascript()],
  ['JSX', ['jsx'], () => javascript({ jsx: true })],
  ['TypeScript', ['ts', 'typescript'], () => javascript({ typescript: true })],
  ['TSX', ['tsx'], () => javascript({ jsx: true, typescript: true })],
  ['Python', ['py', 'python'], () => python()],
  ['CSS', ['css', 'scss', 'less'], () => css()],
  ['HTML', ['html', 'xml', 'svg', 'htm'], () => html()],
  ['JSON', ['json', 'jsonc', 'json5'], () => json()],
  ['SQL', ['sql', 'mysql', 'postgres', 'postgresql', 'sqlite'], () => sql()],
  ['YAML', ['yaml', 'yml'], () => yaml()],
  ['Shell', ['sh', 'bash', 'shell', 'zsh', 'console'], () => shellLang],
  ['PowerShell', ['ps', 'ps1', 'powershell', 'pwsh'], () => psLang],
];

const cache = new Map<string, Language>();

export function languageFor(name: string): Language | null {
  const key = name.trim().toLowerCase();
  if (!key) return null;
  if (cache.has(key)) return cache.get(key)!;
  const def = defs.find((d) => d[1].includes(key));
  if (!def) return null;
  const made = def[2]();
  const lang = made instanceof LanguageSupport ? made.language : made;
  cache.set(key, lang);
  return lang;
}

/** Language descriptions for code blocks inside the markdown editor. */
export const codeLanguages: LanguageDescription[] = defs.map(([name, alias, make]) =>
  LanguageDescription.of({
    name,
    alias,
    support: (() => {
      const m = make();
      return m instanceof LanguageSupport ? m : new LanguageSupport(m);
    })(),
  }),
);
