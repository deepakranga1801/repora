// Copies the viewer templates (HTML/CSS/JS) and the tree-sitter grammars (with their licences) into dist.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
for (const [folder, wanted] of [['templates', /\.(html|css|js)$/], ['grammars', /\.(wasm|LICENSE|md)$/]]) {
  const src = path.join(root, 'src', folder);
  const dest = path.join(root, 'dist', folder);
  fs.mkdirSync(dest, { recursive: true });
  for (const name of fs.readdirSync(src)) if (wanted.test(name)) fs.copyFileSync(path.join(src, name), path.join(dest, name));
  console.log(`${folder} copied ->`, path.relative(root, dest));
}
try { fs.chmodSync(path.join(root, 'dist', 'cli', 'index.js'), 0o755); } catch { /* not built yet / unsupported */ }
