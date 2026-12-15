// Closes browsers other than Chrome, Brave and Edge as soon as they start,
// wherever they were installed. Run by the Windows service as SYSTEM.
//
// Why: Firefox and others install themselves for one user only, into the
// user's own AppData folder, when the admin prompt is cancelled. A standard
// user can do that with no password. The App Control browser block in the
// helper guide stops those programs from starting at all, but only once the
// helper has turned it on. This guard works from the moment Focus Lock is
// installed, and keeps working alongside App Control as a second layer.
//
// It looks at the "original file name" stored inside each program (the same
// thing App Control checks), so renaming the .exe doesn't get around it.
'use strict';

const path = require('node:path');
const { spawn, execFile } = require('node:child_process');

// Original file names of blocked browsers. Keep in step with
// admin/browser-block/FocusLock-BrowserDeny.xml (a test checks this).
const BLOCKED = {
  'firefox.exe': 'Firefox, Tor Browser, Mullvad Browser and other Firefox copies',
  'private_browsing.exe': 'Firefox private browsing launcher',
  'opera.exe': 'Opera and Opera GX',
  'browser_assistant.exe': 'Opera browser assistant',
  'vivaldi.exe': 'Vivaldi',
  'tor.exe': 'Tor',
  'duckduckgo.exe': 'DuckDuckGo',
  'waterfox.exe': 'Waterfox',
  'librewolf.exe': 'LibreWolf',
  'floorp.exe': 'Floorp',
  'browser.exe': 'Yandex Browser',
  'arc.exe': 'Arc',
  'zen.exe': 'Zen Browser',
  'palemoon.exe': 'Pale Moon',
  'mullvadbrowser.exe': 'Mullvad Browser',
  'seamonkey.exe': 'SeaMonkey',
  'maxthon.exe': 'Maxthon',
  'slimjet.exe': 'Slimjet',
  'dragon.exe': 'Comodo Dragon',
  'avastbrowser.exe': 'Avast Secure Browser',
  'avgbrowser.exe': 'AVG Secure Browser',
  'ccleanerbrowser.exe': 'CCleaner Browser',
  'thorium.exe': 'Thorium'
};

// Names too common to trust on their own: only matched by the name stored
// inside the program, never by the file name on disk.
const ORIGINAL_NAME_ONLY = new Set(['browser.exe', 'tor.exe']);

// Chromium, ungoogled-chromium and similar copies call themselves chrome.exe
// but don't read Chrome's policies, so the block list wouldn't apply.
// Only Google's own chrome.exe is allowed.
const CHROME_MAKERS = ['google llc', 'google inc.', 'google inc'];

const lower = s => String(s || '').trim().toLowerCase();

// rows: [{ pid, path, original, company }]. Returns the rows to close, each
// with a reason. windir: programs inside Windows are never touched.
function findBlocked(rows, { windir = 'C:\\Windows' } = {}) {
  const win = lower(windir).replace(/\\+$/, '') + '\\';
  const out = [];
  for (const row of rows) {
    const file = lower(row.path);
    if (!file || file.startsWith(win)) continue;
    const base = lower(path.win32.basename(row.path));
    const original = lower(row.original);
    let reason = null;
    if (BLOCKED[original]) reason = BLOCKED[original];
    else if (BLOCKED[base] && !ORIGINAL_NAME_ONLY.has(base)) reason = BLOCKED[base];
    else if ((original === 'chrome.exe' || base === 'chrome.exe') && !CHROME_MAKERS.includes(lower(row.company))) {
      reason = 'a copy of Chromium that is not Google Chrome';
    }
    if (reason) out.push({ ...row, reason });
  }
  return out;
}

// Parses one line from the PowerShell watcher: pid, path, original file
// name and company, separated by tabs.
function parseRow(line) {
  const [pid, file, original, company] = line.split('\t');
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0 || !file) return null;
  return { pid: n, path: file, original: original || '', company: company || '' };
}

// Lists every running program every few seconds, with the original file
// name and company read from inside the .exe (cached by path, size and
// date, so a swapped file is read again).
const WATCHER = `
$ErrorActionPreference = 'SilentlyContinue'
$cache = @{}
while ($true) {
  $lines = New-Object System.Collections.Generic.List[string]
  foreach ($p in Get-CimInstance Win32_Process -Property ProcessId, ExecutablePath) {
    $file = $p.ExecutablePath
    if (-not $file) { continue }
    $info = [System.IO.FileInfo]::new($file)
    $key = $file + '|' + $info.Length + '|' + $info.LastWriteTimeUtc.Ticks
    if (-not $cache.ContainsKey($key)) {
      $v = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($file)
      $cache[$key] = ([string]$v.OriginalFilename).Trim() + "\`t" + ([string]$v.CompanyName).Trim()
    }
    $lines.Add([string]$p.ProcessId + "\`t" + $file + "\`t" + $cache[$key])
  }
  if ($cache.Count -gt 5000) { $cache.Clear() }
  [Console]::Out.WriteLine('BEGIN')
  foreach ($l in $lines) { [Console]::Out.WriteLine($l) }
  [Console]::Out.WriteLine('END')
  [Console]::Out.Flush()
  Start-Sleep -Seconds 3
}
`;

// isOn(): whether the blocker is on right now. The guard pauses while it is
// off, the same as the block list.
function createBrowserGuard({ isOn = () => true, log = console.log, windir = process.env.windir || 'C:\\Windows' } = {}) {
  let child = null;
  let stopped = false;
  let status = { running: false, closed: 0, lastClosed: null };
  const recent = new Map(); // path -> time last logged, so the log stays short

  function close(row) {
    execFile('taskkill.exe', ['/F', '/T', '/PID', String(row.pid)], { windowsHide: true }, () => {});
    status.closed++;
    status.lastClosed = { name: row.reason, path: row.path, at: Date.now() };
    const last = recent.get(row.path) || 0;
    if (Date.now() - last > 10 * 60 * 1000) {
      recent.set(row.path, Date.now());
      log(new Date().toISOString() + ' closed ' + row.reason + ': ' + row.path);
    }
  }

  function start() {
    if (stopped) return;
    const encoded = Buffer.from(WATCHER, 'utf16le').toString('base64');
    child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], { windowsHide: true });
    status.running = true;
    let buffer = '';
    let batch = null;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      buffer += chunk;
      let i;
      while ((i = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, i).replace(/\r$/, '');
        buffer = buffer.slice(i + 1);
        if (line === 'BEGIN') batch = [];
        else if (line === 'END') {
          if (batch && isOn()) findBlocked(batch, { windir }).forEach(close);
          batch = null;
        } else if (batch) {
          const row = parseRow(line);
          if (row) batch.push(row);
        }
      }
    });
    child.on('exit', code => {
      status.running = false;
      child = null;
      if (!stopped) {
        log('browser guard stopped (code ' + code + '), restarting in 5 seconds');
        setTimeout(start, 5000);
      }
    });
    child.on('error', error => log('browser guard could not start: ' + error.message));
  }

  return {
    start,
    stop() {
      stopped = true;
      if (child) child.kill();
    },
    status: () => ({ ...status })
  };
}

module.exports = { BLOCKED, ORIGINAL_NAME_ONLY, findBlocked, parseRow, createBrowserGuard, WATCHER };
