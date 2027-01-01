// Copies the brand assets from @bloomonn/ui into public/brand, so there is one copy in the repo.
import { cp, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const source = join(here, '..', '..', '..', 'packages', 'ui', 'assets');
const target = join(here, '..', 'public', 'brand');
await mkdir(target, { recursive: true });
await cp(source, target, { recursive: true });
