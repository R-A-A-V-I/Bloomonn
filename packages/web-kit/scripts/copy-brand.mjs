// Copies the brand assets from @bloomonn/ui into the calling app's public/brand, so there is one copy
// in the repo. Run from the app's folder.
import { cp, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const source = join(here, '..', '..', 'ui', 'assets');
const target = join(process.cwd(), 'public', 'brand');
await mkdir(target, { recursive: true });
await cp(source, target, { recursive: true });
