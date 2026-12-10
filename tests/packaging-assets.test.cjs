'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const quoted = value => [...value.matchAll(/['"]([^'"]+)['"]/g)].map(match => match[1]);

test('desktop runtime manifests include every public asset referenced by the player document', () => {
  const html = read('public/index.html');
  const expected = [...new Set([...html.matchAll(/(?:src|href)="\/([^"/?#]+\.(?:js|css|svg))"/g)].map(match => match[1]))];
  assert(expected.length > 5);
  const windowsLine = read('desktop/Package-Windows.ps1').split(/\r?\n/).find(line => line.includes("('public/' + $name)"));
  assert(windowsLine, 'Windows public runtime manifest missing');
  const windows = quoted(windowsLine.match(/@\(([^)]*)\)/)[1]);
  const macBuild = read('mac/build_macos.py').match(/for name in \(([^)]*)\):\r?\n\s*shutil\.copy2\(root \/ "public"/);
  const macAudit = read('mac/audit_archive.py').match(/source_files\.extend\(root \/ "public" \/ name for name in \(([^)]*)\)\)/);
  assert(macBuild && macAudit, 'Mac build and independent audit manifests missing');
  for (const [platform, manifest] of [['Windows', windows], ['Mac build', quoted(macBuild[1])], ['Mac audit', quoted(macAudit[1])]]) {
    for (const file of expected) assert(manifest.includes(file), `${platform} omits player asset ${file}`);
  }
});

test('desktop packages include reviewed JSON configuration required by backend modules', () => {
  const sources = fs.readdirSync(path.join(root, 'lib')).filter(name => name.endsWith('.cjs')).map(name => read('lib/' + name));
  const configs = [...new Set(sources.flatMap(source => [...source.matchAll(/require\(['"]\.\.\/config\/([^'"]+\.json)['"]\)/g)].map(match => match[1])))];
  assert(configs.includes('catalog.json'), 'the reviewed channel catalog must be part of the runtime contract');
  assert(configs.includes('adult-swim-recordings.json'), 'the original-broadcast recording catalog must be part of the runtime contract');
  const windows = read('desktop/Package-Windows.ps1').replaceAll('\\', '/');
  const macBuild = read('mac/build_macos.py'), macAudit = read('mac/audit_archive.py');
  for (const file of configs) {
    assert(windows.includes(`'config/${file}'`), `Windows omits backend config ${file}`);
    assert(macBuild.includes(`root / "config" / "${file}"`), `Mac build omits backend config ${file}`);
    assert(macAudit.includes(`root / "config" / "${file}"`), `Mac audit omits backend config ${file}`);
  }
  const androidBuild = read('android/build.py'), androidAudit = read('android/audit.py');
  assert(androidBuild.includes("('config', '*.json')"), 'Android must include every reviewed backend JSON configuration');
  assert(androidBuild.includes("('lib', '*.cjs')"), 'Android must include the backend recording module');
  for (const file of ['config/adult-swim-recordings.json', 'lib/adult-swim-recordings.cjs']) {
    assert(androidAudit.includes(`'${file}'`), `Android audit does not independently require ${file}`);
  }
});
