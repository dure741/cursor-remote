import { chmodSync, existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const cliPath = join(__dirname, '..', 'bin', 'cli.js');

if (process.platform === 'win32') {
  console.log('postbuild: Windows 跳过 chmod');
} else if (existsSync(cliPath)) {
  chmodSync(cliPath, 0o755);
}
