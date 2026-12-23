#!/usr/bin/env node
/**
 * Zero-dependency project checks: JS syntax, JSON, YAML, SVG/XML, packaging,
 * version consistency, docs presence, relative links, and privacy guards.
 * Run with `npm run check` (Node.js >= 20).
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const errors = [];
const rel = (file) => path.relative(ROOT, file).replace(/\\/g, '/');
const fail = (message) => { errors.push(message); console.error(`✖ ${message}`); };
const ok = (message) => console.log(`✔ ${message}`);

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

const files = walk(ROOT);

/* ------------------------------------------------------------------ *
 * 1. JavaScript syntax
 * ------------------------------------------------------------------ */
let jsCount = 0;
for (const file of files.filter((f) => /\.(m?js)$/.test(f))) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
    jsCount += 1;
  } catch (error) {
    const detail = String(error.stderr || error.message).trim().split(/\r?\n/)[0];
    fail(`JS syntax: ${rel(file)}: ${detail}`);
  }
}
ok(`JS syntax checked (${jsCount} files)`);

/* ------------------------------------------------------------------ *
 * 2. JSON files
 * ------------------------------------------------------------------ */
const jsonFiles = files.filter((f) => f.endsWith('.json'));
for (const file of jsonFiles) {
  try {
    JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    fail(`JSON invalid: ${rel(file)}: ${error.message}`);
  }
}
ok(`JSON parsed (${jsonFiles.length} files)`);

/* ------------------------------------------------------------------ *
 * 3. package.json: metadata, exports, files, scripts, version sync
 * ------------------------------------------------------------------ */
const pkgPath = path.join(ROOT, 'package.json');
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));

for (const field of ['name', 'version', 'description', 'license', 'author', 'type', 'main', 'engines']) {
  if (!pkg[field]) fail(`package.json: missing "${field}"`);
}
if (!/^\d+\.\d+\.\d+$/.test(pkg.version || '')) fail(`package.json: version "${pkg.version}" is not SemVer`);
if (pkg.license !== 'MIT') fail('package.json: license must be MIT');
if (pkg.main && !fs.existsSync(path.join(ROOT, pkg.main))) fail(`package.json: main target missing: ${pkg.main}`);

const checkTarget = (label, target) => {
  if (typeof target !== 'string') { fail(`package.json: ${label} is not a string`); return; }
  if (!target.startsWith('./')) { fail(`package.json: ${label} should start with "./": ${target}`); return; }
  if (!fs.existsSync(path.join(ROOT, target))) fail(`package.json: ${label} target missing: ${target}`);
};
if (!pkg.exports || typeof pkg.exports !== 'object') fail('package.json: exports missing');
else {
  for (const [key, value] of Object.entries(pkg.exports)) {
    if (typeof value === 'string') checkTarget(`exports["${key}"]`, value);
    else if (value && typeof value === 'object') {
      for (const [cond, target] of Object.entries(value)) checkTarget(`exports["${key}"].${cond}`, target);
    } else fail(`package.json: exports["${key}"] has an unsupported value`);
  }
}
for (const entry of pkg.files || []) {
  const target = path.join(ROOT, entry);
  if (!fs.existsSync(target)) fail(`package.json: files entry missing: ${entry}`);
}
for (const script of ['test', 'check', 'ci']) {
  if (!pkg.scripts || typeof pkg.scripts[script] !== 'string' || pkg.scripts[script].trim() === '') {
    fail(`package.json: missing scripts.${script}`);
  }
}
if (pkg.dsh?.bundle?.patch) checkTarget('dsh.bundle.patch', `./${pkg.dsh.bundle.patch.replace(/^\.\//, '')}`);
ok('package.json metadata, exports, files and scripts validated');

const indexSource = fs.readFileSync(path.join(ROOT, 'index.js'), 'utf8');
const versionMatch = indexSource.match(/const VERSION = '([^']+)'/);
if (!versionMatch) fail('index.js: VERSION constant not found');
else if (versionMatch[1] !== pkg.version) fail(`version mismatch: index.js VERSION ${versionMatch[1]} != package.json ${pkg.version}`);

const changelog = fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8');
const topChange = changelog.match(/^## \[([^\]]+)\] - /m);
if (!topChange) fail('CHANGELOG.md: no version heading found');
else if (topChange[1] !== pkg.version) fail(`version mismatch: CHANGELOG top ${topChange[1]} != package.json ${pkg.version}`);
ok('versions are in sync (package.json == index.js == CHANGELOG)');

/* ------------------------------------------------------------------ *
 * 4. YAML files (subset validator sufficient for this repository)
 * ------------------------------------------------------------------ */
function validateYaml(text) {
  const problems = [];
  const lines = text.split(/\r?\n/);
  if (text.charCodeAt(0) === 0xfeff) problems.push('line 1: UTF-8 BOM is not allowed');
  let blockIndent = -1;
  lines.forEach((line, index) => {
    const no = index + 1;
    if (line.includes('\t')) problems.push(`line ${no}: tab character`);
    const indent = (line.match(/^ */) || [''])[0].length;
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) return;
    if (blockIndent >= 0) {
      if (indent > blockIndent) return;
      blockIndent = -1;
    }
    if (trimmed === '---' || trimmed === '...') return;
    if (indent % 2 !== 0) problems.push(`line ${no}: indentation must be a multiple of 2`);
    const withoutEscaped = trimmed.replace(/\\"/g, '');
    if (((withoutEscaped.match(/"/g) || []).length) % 2 !== 0) problems.push(`line ${no}: unbalanced double quotes`);
    const single = trimmed.replace(/''/g, '');
    if (((single.match(/'/g) || []).length) % 2 !== 0) problems.push(`line ${no}: unbalanced single quotes`);
    if (trimmed.startsWith('-')) {
      const rest = trimmed.replace(/^-\s*/, '');
      if (rest === '') return;
      // Scalar list items (e.g. "- Live thinking card") are allowed.
      if (rest.startsWith('{') || rest.startsWith('[')) return;
    } else if (!/^[^:#][^:]*:(\s|$)/.test(trimmed)) {
      problems.push(`line ${no}: expected a "key: value" mapping entry`);
    }
    if (/:\s*[|>][-+]?\s*$/.test(trimmed)) blockIndent = indent;
  });
  return problems;
}

const yamlFiles = files.filter((f) => /\.(yml|yaml)$/.test(f));
for (const file of yamlFiles) {
  for (const problem of validateYaml(fs.readFileSync(file, 'utf8'))) fail(`YAML: ${rel(file)}: ${problem}`);
}
ok(`YAML validated (${yamlFiles.length} files)`);

/* ------------------------------------------------------------------ *
 * 5. SVG / XML well-formedness
 * ------------------------------------------------------------------ */
function validateXml(text) {
  const problems = [];
  const stack = [];
  let roots = 0;
  const tagRe = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<\/?([A-Za-z_][\w:.-]*)((?:"[^"]*"|'[^']*'|[^"'<>])*?)(\/?)>/g;
  let match;
  while ((match = tagRe.exec(text))) {
    const full = match[0];
    if (full.startsWith('<!--') || full.startsWith('<![CDATA[') || full.startsWith('<?') || full.startsWith('<!DOCTYPE')) continue;
    const isClose = full.startsWith('</');
    const tag = match[1];
    const selfClosing = match[3] === '/';
    if (isClose) {
      const open = stack.pop();
      if (open !== tag) problems.push(`mismatched </${tag}> (opened <${open ?? 'none'}>)`);
    } else {
      if (stack.length === 0) roots += 1;
      if (!selfClosing) stack.push(tag);
    }
  }
  if (stack.length > 0) problems.push(`unclosed tags: ${stack.join(', ')}`);
  if (roots !== 1) problems.push(`expected exactly one root element, found ${roots}`);
  return problems;
}

const xmlFiles = files.filter((f) => f.endsWith('.svg') || f.endsWith('.xml'));
for (const file of xmlFiles) {
  for (const problem of validateXml(fs.readFileSync(file, 'utf8'))) fail(`XML: ${rel(file)}: ${problem}`);
}
ok(`SVG/XML validated (${xmlFiles.length} files)`);

/* ------------------------------------------------------------------ *
 * 6. Required project files
 * ------------------------------------------------------------------ */
const required = [
  'README.md', 'LICENSE', 'CHANGELOG.md', 'CONTRIBUTING.md', 'CODE_OF_CONDUCT.md', 'SECURITY.md',
  '.gitignore', '.editorconfig', '.gitattributes',
  '.github/workflows/ci.yml',
  '.github/ISSUE_TEMPLATE/bug_report.yml', '.github/ISSUE_TEMPLATE/feature_request.yml', '.github/ISSUE_TEMPLATE/config.yml',
  '.github/PULL_REQUEST_TEMPLATE.md', '.github/dependabot.yml',
  'docs/preview.svg',
];
for (const file of required) {
  if (!fs.existsSync(path.join(ROOT, file))) fail(`required file missing: ${file}`);
}
ok(`required files present (${required.length})`);

/* ------------------------------------------------------------------ *
 * 7. README relative links
 * ------------------------------------------------------------------ */
const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
for (const match of readme.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
  const target = match[1];
  if (/^(https?:|mailto:|#)/.test(target)) continue;
  const clean = target.split('#')[0];
  if (clean === '') continue;
  if (!fs.existsSync(path.join(ROOT, clean))) fail(`README.md: broken relative link: ${target}`);
}
ok('README relative links validated');

/* ------------------------------------------------------------------ *
 * 8. Privacy and temporary-file guards
 * ------------------------------------------------------------------ */
const forbidden = [
  { re: /[A-Za-z]:[\\/]+Users[\\/]+/i, label: 'absolute Windows user path' },
  { re: /\/Users\/[A-Za-z0-9._-]+\//, label: 'absolute macOS user path' },
  { re: /huboy/i, label: 'personal user name' },
  { re: /胡乱玩/, label: 'private workspace name' },
  { re: /dsh-deep-think:mode.*huboy/i, label: 'private value' },
  { re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/, label: 'GitHub token' },
  { re: /\bsk-[A-Za-z0-9]{16,}\b/, label: 'API key' },
];
const textExtensions = /\.(js|mjs|json|md|yml|yaml|svg|txt|html|css)$/i;
for (const file of files.filter((f) => textExtensions.test(f))) {
  if (rel(file) === 'scripts/check.mjs') continue; // contains the guard patterns themselves
  const text = fs.readFileSync(file, 'utf8');
  for (const rule of forbidden) {
    if (rule.re.test(text)) fail(`privacy guard: ${rel(file)} looks like it contains a ${rule.label}`);
  }
}
const tempPatterns = /(^|\/)(\.scr-|\.probe-|\.check-|\.dbg\.|\.patch-|\.tail-|\.dump-)/;
for (const file of files) {
  if (tempPatterns.test(rel(file))) fail(`temporary file must not be committed: ${rel(file)}`);
}
ok('privacy and temporary-file guards passed');

/* ------------------------------------------------------------------ */
if (errors.length > 0) {
  console.error(`\n${errors.length} check(s) failed.`);
  process.exit(1);
}
console.log('\nAll project checks passed.');
