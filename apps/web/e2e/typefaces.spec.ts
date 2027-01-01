import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { expect, test, type BrowserContextOptions } from '@playwright/test';
import { signIn, totp } from './support';

/**
 * Captures the same real screen in each candidate typeface, for the typeface decision (the font is
 * one token, --bn-font-sans). Run with CAPTURE_TYPEFACES=<output dir>; skipped otherwise.
 */
const output = process.env.CAPTURE_TYPEFACES;
const require = createRequire(import.meta.url);
const fontFile = (pkg: string, file: string) =>
  join(dirname(require.resolve(`${pkg}/package.json`)), 'files', file);

const CANDIDATES = [
  {
    key: 'figtree',
    family: 'Figtree Variable',
    faces: [
      ['100 900', fontFile('@fontsource-variable/figtree', 'figtree-latin-wght-normal.woff2')],
    ],
  },
  {
    key: 'inter',
    family: 'Inter Variable',
    faces: [['100 900', fontFile('@fontsource-variable/inter', 'inter-latin-wght-normal.woff2')]],
  },
  {
    key: 'ibm-plex-sans',
    family: 'IBM Plex Sans',
    faces: ['400', '500', '600', '700'].map((w) => [
      w,
      fontFile('@fontsource/ibm-plex-sans', `ibm-plex-sans-latin-${w}-normal.woff2`),
    ]),
  },
] as const;

test.skip(!output, 'set CAPTURE_TYPEFACES to capture');
test.describe.configure({ mode: 'serial' });

test('the audit log and home page in each typeface', async ({ browser }, info) => {
  test.setTimeout(120_000);
  const { owner } = JSON.parse(
    readFileSync(new URL('../test-results-run.json', import.meta.url), 'utf8'),
  ) as { owner: string };
  const context = await browser.newContext({
    ...(info.project.use as BrowserContextOptions),
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  // Serve the candidate fonts from the page's own origin so the CSP (font-src 'self') allows them.
  await page.route('**/__typefaces/**', async (route) => {
    const file = decodeURIComponent(
      new URL(route.request().url()).pathname.replace('/__typefaces/', ''),
    );
    await route.fulfill({ body: readFileSync(file), contentType: 'font/woff2' });
  });

  await signIn(page, owner);
  await expect(page.getByRole('heading', { name: /Noor/ })).toBeVisible();
  // A fresh owner from global setup: enrol an authenticator so the admin pages show.
  await page.goto('/verify');
  await page.getByRole('button', { name: 'Set up authenticator app' }).click();
  await page.getByText("Can't scan? Enter this key instead").click();
  const secret = (await page.locator('details code').textContent()) ?? '';
  await page.getByLabel('6-digit code from your app').fill(totp(secret));
  await page.getByRole('button', { name: 'Turn on two-step sign-in' }).click();
  await page.getByRole('button', { name: "I've saved them" }).click();
  await expect(page.getByText('Two-step verified')).toBeVisible();

  for (const candidate of CANDIDATES) {
    const css = [
      ...candidate.faces.map(
        ([weight, file]) =>
          `@font-face{font-family:'${candidate.family}';src:url('/__typefaces/${encodeURIComponent(file)}') format('woff2');font-weight:${weight};font-display:block}`,
      ),
      `:root{--bn-font-sans:'${candidate.family}', ui-sans-serif, system-ui, sans-serif !important}`,
    ].join('\n');
    for (const [name, path] of [
      ['home', '/'],
      ['audit', '/settings/audit'],
    ] as const) {
      await page.goto(path);
      await page.addStyleTag({ content: css });
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(300);
      await page.screenshot({ path: join(output ?? '.', `${name}-${candidate.key}.png`) });
    }
  }
  await context.close();
});
