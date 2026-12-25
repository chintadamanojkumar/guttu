import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { describe, inspect, look } from './guttu.mjs';

const labels = (code, section, isHtml = false) =>
  inspect('a.js', code, isHtml).findings.filter((f) => f.section === section).map((f) => f.label).sort();

test('server calls show method and address', () => {
  assert.deepEqual(
    labels(`
      fetch("/a");
      window.fetch("/b", { method: "post" });
      fetch(API + "/c/" + user.id, options);
      fetch(\`/d/\${id}\`, { ...base });
      axios.delete("/e");
      axios({ url: "/f", method: "PUT" });
      xhr.open("GET", "/g");
      new WebSocket("wss://h");
      $.get("/i");
    `, 'network'),
    ['(method unknown) ${API}/c/${user.id}', '(method unknown) /d/${id}', 'DELETE /e', 'GET /a', 'GET /g', 'GET /i', 'POST /b', 'PUT /f', 'WebSocket wss://h'].sort(),
  );
});

test('look-alikes are not reported', () => {
  assert.deepEqual(
    labels('// fetch("/comment")\nconst s = "fetch(\'/string\')"; this.fetch("/own"); $.get("key"); window.open("/page"); dialog.open("GET");', 'network'),
    [],
  );
});

test('storage, device features, Electron and eval', () => {
  assert.deepEqual(
    labels('localStorage.setItem("theme", x); document.cookie = "a=1"; let c = document.cookie;', 'storage'),
    ['cookie: reads cookies', 'cookie: saves a=1', 'localStorage: saves "theme"'],
  );
  assert.deepEqual(labels('navigator.mediaDevices.getUserMedia({ video: true, audio: false })', 'permission'), ['camera']);
  assert.deepEqual(labels('navigator.mediaDevices?.getUserMedia({ video: { width: 1 }, audio })', 'permission'), ['camera and microphone']);
  assert.deepEqual(labels('electron.ipcRenderer.invoke("save")', 'desktop'), ['ipcRenderer.invoke "save"']);
  assert.deepEqual(labels('eval(x); new Function(y); function z() {}', 'code'), ['Function', 'eval']);
});

test('proof points at the exact place, also inside a page', () => {
  const page = '<!-- <script>fetch("/old")</script> -->\n<script type="application/json">{"a":1}</script>\n<p>x</p><script>\n  fetch("/x");</script>';
  const { findings, unread } = inspect('p.html', page, true);
  assert.deepEqual(unread, []);
  assert.deepEqual(findings, [{ section: 'network', label: 'GET /x', file: 'p.html', line: 4, column: 3, code: 'fetch("/x")' }]);
  const sameLine = '<p>x</p><script async>fetch("/y")</script>';
  assert.equal(inspect('p.html', sameLine, true).findings[0].column, sameLine.indexOf('fetch') + 1);
});

test('terminal control codes never reach the report', () => {
  const report = { target: 't', files: 1, bytes: 1, ...inspect('a.js', 'fetch("/\x1b[2J\u202e\x9bx"); fetch("/\\x1b[31m")', false) };
  assert.doesNotMatch(describe(report), /[^\P{C}\n]/u);
});

test('folder: skips node_modules and says what it could not read', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'guttu-'));
  t.after(() => rmSync(folder, { recursive: true }));
  const files = { 'src/app.js': 'fetch("/ok")', 'broken.js': 'let = = 1', 'view.tsx': 'x', 'node_modules/lib/i.js': 'fetch("/lib")' };
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), text);
  }
  const report = await look(folder);
  assert.deepEqual(report.findings.map((f) => `${f.file}:${f.line} ${f.label}`), [`${join('src', 'app.js')}:1 GET /ok`]);
  assert.deepEqual(report.unread.map((u) => u.file).sort(), ['broken.js', 'view.tsx']);
});

test('website: follows scripts and imports, and reports a missing one', async (t) => {
  const asked = [];
  const site = {
    '/': ['text/html', '<script src="js/app.js?a=1&amp;b=2"></script><script type="module" src="/gone.js"></script>'],
    '/js/app.js?a=1&b=2': ['text/javascript', 'import "./part.js"; import "react"; fetch("/never-called")'],
    '/js/part.js': ['text/javascript', 'localStorage.getItem("k")'],
  };
  const server = createServer((request, response) => {
    asked.push(request.url);
    const [type, body] = site[request.url] ?? [];
    response.writeHead(type ? 200 : 404, { 'content-type': type ?? 'text/plain' }).end(body);
  });
  await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
  t.after(() => server.close());
  const root = `http://127.0.0.1:${server.address().port}`;
  const report = await look(root);
  assert.deepEqual(asked.sort(), ['/', '/gone.js', '/js/app.js?a=1&b=2', '/js/part.js']);
  assert.ok(report.findings.some((f) => f.label === 'GET /never-called' && f.file === `${root}/js/app.js?a=1&b=2`));
  assert.ok(report.findings.some((f) => f.label === 'localStorage: reads "k"'));
  assert.deepEqual(report.unread, [{ file: `${root}/gone.js`, why: 'the server answered 404' }]);
});
