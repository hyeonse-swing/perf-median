import { execFileSync } from 'node:child_process';
import { cp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const tscBin = join(dirname(require.resolve('typescript/package.json')), 'bin', 'tsc');

function runTsc(configFile) {
  execFileSync(process.execPath, [tscBin, '-p', join(root, configFile)], {
    cwd: root,
    stdio: 'inherit',
  });
}

await rm(join(root, 'dist'), { recursive: true, force: true });
runTsc('tsconfig.esm.json');
// NodeNext uses the nearest package.json to choose each source file's format.
const commonJsSources = join(root, 'dist', '.cjs-src');
const commonJsPackage = '{\n  "type": "commonjs"\n}\n';
try {
  await cp(join(root, 'src'), commonJsSources, { recursive: true });
  await writeFile(join(commonJsSources, 'package.json'), commonJsPackage, 'utf8');
  runTsc('tsconfig.cjs.json');
  await writeFile(join(root, 'dist', 'cjs', 'package.json'), commonJsPackage, 'utf8');
} finally {
  await rm(commonJsSources, { recursive: true, force: true });
}
