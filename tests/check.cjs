const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { root } = require('./runtime.cjs');
const seen = new Set();
for (const name of fs.readdirSync(root).filter(f => f.endsWith('.gs'))) {
  const code = fs.readFileSync(path.join(root, name), 'utf8');
  new vm.Script(code, { filename: name });
  for (const match of code.matchAll(/^function (\w+)\(/gm)) {
    if (seen.has(match[1])) throw Error('Duplicate global function: ' + match[1]);
    seen.add(match[1]);
  }
}
console.log('Apps Script syntax and duplicate-global checks passed.');
