import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderCss } from './render.js';

const out = dirname(fileURLToPath(import.meta.url));
await mkdir(out, { recursive: true });
await writeFile(join(out, 'theme.css'), renderCss());
