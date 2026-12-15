const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const guard = require('../app/core/browserguard');
const policy = require('../app/core/policy');
const rules = require('../app/core/rules');

const xml = fs.readFileSync(path.join(__dirname, '../app/admin/browser-block/FocusLock-BrowserDeny.xml'), 'utf8')
  .replace(/<!--[\s\S]*?-->/g, '');
const row = (file, original = '', company = '') => ({ pid: 1234, path: file, original, company });

test('browser guard: blocks the same browsers as App Control', () => {
  const xmlNames = [...xml.matchAll(/FileName="([^"]+)"/g)].map(m => m[1].toLowerCase()).sort();
  assert.deepEqual(Object.keys(guard.BLOCKED).sort(), xmlNames);
});

test('browser guard: closes Firefox installed just for the user in AppData', () => {
  const found = guard.findBlocked([
    row('C:\\Users\\JM\\AppData\\Local\\Mozilla Firefox\\firefox.exe', 'firefox.exe', 'Mozilla Corporation')
  ]);
  assert.equal(found.length, 1);
  assert.match(found[0].reason, /Firefox/);
});

test('browser guard: renaming the .exe does not get around it', () => {
  const found = guard.findBlocked([row('C:\\Users\\JM\\Downloads\\notes.exe', 'firefox.exe', 'Mozilla Corporation')]);
  assert.equal(found.length, 1);
});

test('browser guard: a file with no stored name is caught by its file name, except generic names', () => {
  assert.equal(guard.findBlocked([row('D:\\portable\\Opera.exe')]).length, 1);
  assert.equal(guard.findBlocked([row('C:\\Work\\Tool\\browser.exe', 'browser.exe', 'Yandex')]).length, 1);
  assert.equal(guard.findBlocked([row('C:\\Work\\Tool\\browser.exe', 'workbrowser.exe', 'Acme')]).length, 0);
});

test('browser guard: Chrome, Brave, Edge and WebView2 keep running', () => {
  const found = guard.findBlocked([
    row('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'chrome.exe', 'Google LLC'),
    row('C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe', 'brave.exe', 'Brave Software, Inc.'),
    row('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'msedge.exe', 'Microsoft Corporation'),
    row('C:\\Program Files (x86)\\Microsoft\\EdgeWebView\\Application\\131.0\\msedgewebview2.exe', 'msedgewebview2.exe', 'Microsoft Corporation'),
    row('C:\\Program Files\\Microsoft Office\\root\\Office16\\WINWORD.EXE', 'WinWord.exe', 'Microsoft Corporation')
  ]);
  assert.deepEqual(found, []);
});

test('browser guard: Chromium copies that call themselves chrome.exe are closed', () => {
  const found = guard.findBlocked([row('C:\\Users\\JM\\AppData\\Local\\Chromium\\Application\\chrome.exe', 'chrome.exe', 'The Chromium Authors')]);
  assert.equal(found.length, 1);
  assert.match(found[0].reason, /Chromium/);
});

test('browser guard: never touches programs inside Windows', () => {
  assert.deepEqual(guard.findBlocked([row('C:\\Windows\\System32\\tor.exe', 'tor.exe')], { windir: 'C:\\Windows' }), []);
});

test('browser guard: reads the watcher lines', () => {
  assert.deepEqual(guard.parseRow('42\tC:\\a\\firefox.exe\tfirefox.exe\tMozilla Corporation'),
    { pid: 42, path: 'C:\\a\\firefox.exe', original: 'firefox.exe', company: 'Mozilla Corporation' });
  assert.equal(guard.parseRow('BEGIN'), null);
  assert.equal(guard.parseRow('0\t\t\t'), null);
});

test('browser guard: the watcher script has no JavaScript leftovers', () => {
  assert.doesNotMatch(guard.WATCHER, /\$\{/);
  assert.match(guard.WATCHER, /OriginalFilename/);
  assert.match(guard.WATCHER, /"`t"/);
});

test('browser downloads: the installers of blocked browsers are blocked all the time', () => {
  const state = rules.defaultState();
  const list = policy.blocklist(state, Date.UTC(2026, 11, 15, 12));
  for (const site of ['download.mozilla.org', 'firefox.com', 'opera.com', 'vivaldi.com', 'torproject.org', 'librewolf.net']) {
    assert.ok(list.includes(site), site);
  }
  for (const kept of ['google.com', 'brave.com', 'microsoft.com', 'duckduckgo.com', 'mozilla.org']) {
    assert.ok(!list.includes(kept), kept);
  }
});
