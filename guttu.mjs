#!/usr/bin/env node
import { globSync, readFileSync, statSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { parse } from 'acorn';

const MAX_BYTES = 5 * 1024 * 1024;
const MAX_DOWNLOADS = 100;
const SHOWN_PER_SECTION = 15;

const SECTIONS = {
  network: 'TALKS TO SERVERS',
  storage: 'REMEMBERS THINGS IN THE BROWSER',
  permission: 'USES DEVICE FEATURES',
  desktop: 'DESKTOP APP MESSAGES (ELECTRON)',
  code: 'RUNS TEXT AS CODE',
  events: 'REACTS TO',
  modules: 'LOADS OTHER CODE',
  clue: 'PROBABLY USES (text clues, not certain)',
};

const CLUES = {
  React: /react\.(?:transitional\.)?element|react-dom/,
  'Next.js': /__NEXT_DATA__|\/_next\/static/,
  Vue: /__vue_app__|__VUE__/,
  Angular: /ng-version=|ɵɵdefineComponent/,
  Svelte: /__svelte/,
  jQuery: /jQuery v\d|jquery(?:\.min)?\.js/,
  'Three.js': /THREE\.WebGLRenderer/,
  WordPress: /\/wp-(?:content|includes)\//,
  Shopify: /cdn\.shopify\.com/,
  Firebase: /firebaseio\.com|firebaseapp\.com/,
  Stripe: /js\.stripe\.com/,
  'Google Analytics or Tag Manager': /googletagmanager\.com|google-analytics\.com/,
  'Meta Pixel': /connect\.facebook\.net/,
};

// Pages can hide terminal control codes in their code, so none may reach the screen.
const clean = (text, limit = 160) => {
  const line = text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ').trim();
  return line.length > limit ? `${line.slice(0, limit)}…` : line;
};

const dotted = (node) => {
  if (node.type === 'Identifier') return node.name;
  if (node.type === 'ThisExpression') return 'this';
  if (node.type === 'ChainExpression') return dotted(node.expression);
  if (node.type !== 'MemberExpression') return '…';
  const { computed, property } = node;
  const name = !computed ? property.name : property.type === 'Literal' ? property.value : '…';
  return `${dotted(node.object)}.${name}`;
};
const globalPath = (node) => dotted(node).replace(/^(?:window|globalThis|self)\./, '');

const valueOf = (node) => {
  if (!node) return '(nothing)';
  if (node.type === 'Literal') return String(node.value);
  if (node.type === 'TemplateLiteral')
    return node.quasis
      .map((part, i) => part.value.raw + (node.expressions[i] ? valueOf(node.expressions[i]) : ''))
      .join('');
  if (node.type === 'BinaryExpression' && node.operator === '+')
    return valueOf(node.left) + valueOf(node.right);
  return `\${${dotted(node)}}`;
};

const option = (node, key) =>
  node?.type === 'ObjectExpression'
    ? node.properties.find((p) => p.type === 'Property' && (p.key.name ?? p.key.value) === key)?.value
    : undefined;

const methodIn = (options) => {
  const method = option(options, 'method') ?? option(options, 'type');
  if (method) return method.type === 'Literal' ? String(method.value).toUpperCase() : valueOf(method);
  const certain = !options || (options.type === 'ObjectExpression' && options.properties.every((p) => p.type === 'Property'));
  return certain ? 'GET' : '(method unknown)';
};

const mediaIn = (options) => {
  const wanted = Object.entries({ video: 'camera', audio: 'microphone' })
    .filter(([key]) => option(options, key) && option(options, key).value !== false)
    .map(([, label]) => label);
  return wanted.join(' and ') || 'camera or microphone';
};

const HTTP_METHOD = /^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/i;
const STORAGE_VERB = { getItem: 'reads', setItem: 'saves', removeItem: 'deletes' };

// Each rule: what is called, which section it belongs to, and how to say it. No text means no finding.
const CALLS = [
  [/^fetch$/, 'network', (_, [url, options]) => `${methodIn(options)} ${valueOf(url)}`],
  [/^axios\.(get|post|put|patch|delete|head)$/, 'network', ([, verb], [url]) => `${verb.toUpperCase()} ${valueOf(url)}`],
  [/^(?:axios|(?:\$|jQuery)\.ajax)$/, 'network', (_, [first, second]) =>
    first?.type === 'ObjectExpression'
      ? `${methodIn(first)} ${valueOf(option(first, 'url'))}`
      : `${methodIn(second)} ${valueOf(first)}`],
  // Minifiers reuse the name $, so only accept an argument that looks like an address.
  [/^(?:\$|jQuery)\.(get|getJSON|post)$/, 'network', ([, verb], [url]) =>
    valueOf(url).includes('/') && `${verb === 'post' ? 'POST' : 'GET'} ${valueOf(url)}`],
  [/\.open$/, 'network', (_, [method, url]) =>
    url && HTTP_METHOD.test(valueOf(method)) && `${valueOf(method).toUpperCase()} ${valueOf(url)}`],
  [/^navigator\.sendBeacon$/, 'network', (_, [url]) => `POST ${valueOf(url)} (in the background)`],
  [/^new (WebSocket|EventSource)$/, 'network', ([, kind], [url]) => `${kind} ${valueOf(url)}`],
  [/^(localStorage|sessionStorage)\.(getItem|setItem|removeItem)$/, 'storage', ([, store, verb], [key]) =>
    `${store}: ${STORAGE_VERB[verb]} "${valueOf(key)}"`],
  [/^indexedDB\.open$/, 'storage', (_, [name]) => `indexedDB: opens "${valueOf(name)}"`],
  [/^navigator\.mediaDevices\.getUserMedia$/, 'permission', (_, [options]) => mediaIn(options)],
  [/^navigator\.mediaDevices\.getDisplayMedia$/, 'permission', () => 'screen recording'],
  [/^navigator\.geolocation\.(?:getCurrentPosition|watchPosition)$/, 'permission', () => 'location'],
  [/^Notification\.requestPermission$/, 'permission', () => 'notifications'],
  [/^navigator\.clipboard\.(read|write)(?:Text)?$/, 'permission', ([, verb]) => `clipboard (${verb})`],
  [/(?:^|\.)(ipcRenderer|ipcMain)\.(invoke|send|sendSync|on|once|handle)$/, 'desktop', ([, side, verb], [channel]) =>
    `${side}.${verb} "${valueOf(channel)}"`],
  [/(?:^|\.)contextBridge\.exposeInMainWorld$/, 'desktop', (_, [name]) => `gives the page window.${valueOf(name)}`],
  [/(?:^|\.)shell\.openExternal$/, 'desktop', (_, [url]) => `opens ${valueOf(url)} outside the app`],
  [/^(?:new )?(eval|Function)$/, 'code', ([, name]) => name],
  [/(?:^|\.)addEventListener$/, 'events', (_, [event]) => event?.type === 'Literal' && valueOf(event)],
  [/^require$/, 'modules', (_, [name]) => name?.type === 'Literal' && valueOf(name)],
];

const parseJs = (code) => {
  const options = { ecmaVersion: 'latest', locations: true, allowHashBang: true, allowReturnOutsideFunction: true };
  try {
    return parse(code, { ...options, sourceType: 'module' });
  } catch (moduleError) {
    try {
      return parse(code, { ...options, sourceType: 'script' });
    } catch {
      throw moduleError;
    }
  }
};

const inspectJs = (file, code) => {
  const findings = [];
  const imports = [];
  const written = new Set();
  const add = (section, label, node) =>
    label && findings.push({
      section, label: clean(label), file, line: node.loc.start.line, column: node.loc.start.column + 1,
      code: clean(code.slice(node.start, Math.min(node.end, node.start + 400)), 100),
    });

  const stack = [parseJs(code)];
  while (stack.length) {
    const node = stack.pop();
    if (node.type === 'CallExpression' || node.type === 'NewExpression') {
      const path = (node.type === 'NewExpression' ? 'new ' : '') + globalPath(node.callee);
      for (const [pattern, section, say] of CALLS) {
        const match = path.match(pattern);
        if (match) add(section, say(match, node.arguments), node);
      }
    } else if (node.type === 'AssignmentExpression' && globalPath(node.left) === 'document.cookie') {
      written.add(node.left);
      add('storage', `cookie: saves ${valueOf(node.right)}`, node);
    } else if (node.type === 'MemberExpression' && globalPath(node) === 'document.cookie' && !written.has(node)) {
      add('storage', 'cookie: reads cookies', node);
    } else if (node.source?.type === 'Literal') {
      imports.push(node.source.value);
      add('modules', node.source.value, node);
    }
    for (const child of Object.values(node).flat()) if (typeof child?.type === 'string') stack.push(child);
  }
  return { findings, imports };
};

const attribute = (tag, name) => {
  const match = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i'));
  return (match?.[1] ?? match?.[2] ?? match?.[3])?.replaceAll('&amp;', '&');
};
const RUNS = /^(?:|module|(?:text|application)\/(?:x-)?(?:java|ecma)script)$/i;

export const inspect = (file, text, isHtml) => {
  const result = { findings: [], imports: [], unread: [] };
  const read = (code) => {
    try {
      const { findings, imports } = inspectJs(file, code);
      result.findings.push(...findings);
      result.imports.push(...imports);
    } catch (error) {
      result.unread.push({ file, why: clean(error.message) });
    }
  };
  const place = (index) => {
    const before = text.slice(0, index).split('\n');
    return { line: before.length, column: before.at(-1).length + 1 };
  };

  if (!isHtml) read(text);
  // The comment branch comes first so scripts that are commented out are skipped.
  else for (const match of text.matchAll(/<!--[\s\S]*?-->|<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const [whole, tag, code] = match;
    if (tag === undefined || !RUNS.test(attribute(tag, 'type')?.trim() ?? '')) continue;
    const src = attribute(tag, 'src');
    if (src) {
      result.imports.push(src);
      result.findings.push({ section: 'modules', label: clean(src), file, ...place(match.index), code: clean(whole, 100) });
    } else {
      // Blank out the page before the script so line and column numbers stay those of the page.
      const start = match.index + `<script${tag}>`.length;
      read(text.slice(0, start).replace(/[^\n]/g, ' ') + code);
    }
  }

  for (const [label, pattern] of Object.entries(CLUES)) {
    const match = text.match(pattern);
    if (match) result.findings.push({ section: 'clue', label, file, ...place(match.index), code: clean(match[0]) });
  }
  return result;
};

const isHtmlName = (name) => /^\.html?$/i.test(extname(name));

const lookInFolder = (target) => {
  const report = { target, files: 0, bytes: 0, findings: [], unread: [] };
  const isFolder = statSync(target).isDirectory();
  const names = isFolder
    ? globSync('**/*.{js,mjs,cjs,html,htm,ts,tsx,jsx,vue,svelte}', {
        cwd: target,
        exclude: (path) => ['node_modules', '.git'].includes(basename(path)),
      }).sort()
    : [basename(target)];
  for (const name of names) {
    const path = isFolder ? join(target, name) : target;
    const { size } = statSync(path);
    if (/\.(?:tsx?|jsx|vue|svelte)$/i.test(name)) report.unread.push({ file: name, why: 'needs to be built into plain JavaScript first' });
    else if (size > MAX_BYTES) report.unread.push({ file: name, why: 'bigger than 5 MB' });
    else merge(report, inspect(name, readFileSync(path, 'utf8'), isHtmlName(name)), size);
  }
  return report;
};

const merge = (report, { findings, unread }, bytes) => {
  report.files += 1;
  report.bytes += bytes;
  report.findings.push(...findings);
  report.unread.push(...unread);
};

const download = async (url) => {
  const response = await fetch(url, { headers: { 'user-agent': 'guttu' }, signal: AbortSignal.timeout(20_000) });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`the server answered ${response.status}`);
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body ?? []) {
    bytes += chunk.length;
    if (bytes > MAX_BYTES) throw new Error('bigger than 5 MB');
    chunks.push(chunk);
  }
  return { url: response.url, type: response.headers.get('content-type') ?? '', text: Buffer.concat(chunks).toString(), bytes };
};

const lookAtSite = async (target) => {
  const report = { target, files: 0, bytes: 0, findings: [], unread: [] };
  const seen = new Set();
  const pages = new Set();
  const queue = [];
  const follow = (specifier, base) => {
    // A bare name such as "react" is not an address, so there is nothing to download.
    if (!/^(?:https?:|\.{0,2}\/)/i.test(specifier) && !pages.has(base)) return;
    const url = URL.parse(specifier, base);
    if (!/^https?:$/.test(url?.protocol)) return;
    url.hash = '';
    if (!seen.has(url.href)) queue.push(url.href);
    seen.add(url.href);
  };

  const first = await download(target);
  if (/html/i.test(first.type)) pages.add(first.url);
  else if (!/javascript/i.test(first.type)) throw new Error(`not a web page or JavaScript (${clean(first.type) || 'unknown type'})`);
  seen.add(first.url);
  const add = (page) => {
    const result = inspect(page.url, page.text, pages.has(page.url));
    merge(report, result, page.bytes);
    for (const specifier of result.imports) follow(specifier, page.url);
  };
  add(first);

  let downloads = 0;
  while (queue.length && downloads < MAX_DOWNLOADS) {
    const batch = queue.splice(0, Math.min(8, MAX_DOWNLOADS - downloads));
    downloads += batch.length;
    const results = await Promise.allSettled(batch.map(download));
    results.forEach((result, i) => {
      if (result.status === 'fulfilled') add(result.value);
      else report.unread.push({ file: batch[i], why: clean(result.reason.message) });
    });
  }
  for (const file of queue) report.unread.push({ file, why: `stopped after ${MAX_DOWNLOADS} downloads` });
  return report;
};

export const look = async (target) => {
  const report = /^https?:\/\//i.test(target) ? await lookAtSite(target) : lookInFolder(target);
  report.findings.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line || a.column - b.column));
  return report;
};

export const describe = (report) => {
  const out = [`guttu: ${clean(report.target)}`, `Read ${report.files} file(s), ${Math.ceil(report.bytes / 1024)} KB. None of the code was run.`];
  for (const [section, title] of Object.entries(SECTIONS)) {
    const groups = Object.values(Object.groupBy(report.findings.filter((f) => f.section === section), (f) => `=${f.label}`));
    if (!groups.length) continue;
    out.push('', `${title} (${groups.length})`);
    for (const [proof, ...others] of groups.slice(0, SHOWN_PER_SECTION)) {
      out.push(`  ${proof.label}${others.length ? `  [${others.length + 1} places]` : ''}`);
      out.push(`      proof: ${clean(proof.file)}:${proof.line}:${proof.column}  ${proof.code}`);
    }
    if (groups.length > SHOWN_PER_SECTION) out.push(`  … ${groups.length - SHOWN_PER_SECTION} more, use --json to see all`);
  }
  if (report.unread.length) {
    out.push('', `COULD NOT READ (${report.unread.length})`);
    for (const { file, why } of report.unread.slice(0, SHOWN_PER_SECTION)) out.push(`  ${clean(file)}: ${why}`);
    if (report.unread.length > SHOWN_PER_SECTION) out.push(`  … ${report.unread.length - SHOWN_PER_SECTION} more, use --json to see all`);
  }
  out.push('', 'This shows what the code can do, not what it did. Server code and code loaded later are not visible.');
  return out.join('\n');
};

const HELP = `guttu: see what a website or JavaScript app does, with proof.

  guttu https://example.com     look at a website
  guttu ./my-app                look at a folder or file
  guttu ./my-app --json         print every finding as JSON`;

if (import.meta.main) {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: { json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
    });
    if (values.help || positionals.length !== 1) {
      console.log(HELP);
      process.exitCode = values.help ? 0 : 1;
    } else {
      const report = await look(positionals[0]);
      console.log(values.json ? JSON.stringify(report, null, 2) : describe(report));
      if (!report.files) process.exitCode = 1;
    }
  } catch (error) {
    console.error(`guttu: ${clean(error.cause?.message ?? error.message)}`);
    process.exitCode = 1;
  }
}
