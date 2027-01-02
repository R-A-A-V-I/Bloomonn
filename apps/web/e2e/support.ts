import { createHmac } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

const MAILPIT = process.env.MAILPIT_URL ?? 'http://127.0.0.1:8025';

async function messagesTo(to: string): Promise<{ ID: string; Subject: string }[]> {
  const response = await fetch(
    `${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}&limit=20`,
  );
  return ((await response.json()) as { messages: { ID: string; Subject: string }[] }).messages;
}

/**
 * Sends a sign-in code by running `send`, then returns the code from the new email in Mailpit.
 * Emails that were already there are ignored, so an older code is never picked up.
 */
export async function codeFrom(to: string, send: () => Promise<void>): Promise<string> {
  const seen = new Set((await messagesTo(to)).map((m) => m.ID));
  await send();
  for (let attempt = 0; attempt < 40; attempt++) {
    const fresh = (await messagesTo(to)).find(
      (m) => !seen.has(m.ID) && /sign-in code/.test(m.Subject),
    );
    const code = fresh ? /(\d{6})/.exec(fresh.Subject)?.[1] : undefined;
    if (code) return code;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`no sign-in code for ${to}`);
}

/** Fills in the sign-in form already on screen and signs in with the emailed code. */
export async function completeSignIn(page: Page, email: string) {
  await page.getByLabel('Work email').fill(email);
  const code = await codeFrom(email, async () => {
    await page.getByRole('button', { name: 'Email me a code' }).click();
    await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
  });
  await page.getByLabel('Sign-in code').fill(code);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

export async function signIn(page: Page, email: string, path = '/') {
  await page.goto(path);
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await completeSignIn(page, email);
}

/** RFC 6238 TOTP, as an authenticator app computes it. */
export function totp(base32Secret: string, at = Date.now()): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const char of base32Secret.replace(/=+$/, '').toUpperCase())
    bits += alphabet.indexOf(char).toString(2).padStart(5, '0');
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const digest = createHmac('sha1', key).update(counter).digest();
  const offset = (digest[digest.length - 1] ?? 0) & 0xf;
  return ((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).toString().padStart(6, '0');
}

/** Adds an authenticator app on the "second step" page and saves the backup codes. */
export async function enrolAuthenticator(page: Page) {
  await page.getByRole('button', { name: 'Set up authenticator app' }).click();
  await page.getByText("Can't scan? Enter this key instead").click();
  const secret = (await page.locator('details code').textContent()) ?? '';
  await page.getByLabel('6-digit code from your app').fill(totp(secret));
  await page.getByRole('button', { name: 'Turn on two-step sign-in' }).click();
  await page.getByRole('button', { name: "I've saved them" }).click();
}

/**
 * WCAG 2.2 AA scan of the current page; any violation fails the test. Pass `within` to scan only an
 * open menu or dialog: while one is open, Radix hides the rest of the page from assistive tech and
 * traps focus, which axe would otherwise report against the hidden background.
 */
export async function expectAccessible(page: Page, within?: string) {
  const builder = new AxeBuilder({ page });
  if (within) builder.include(within);
  const results = await builder
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(
    results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
  ).toEqual([]);
}
