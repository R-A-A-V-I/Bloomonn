import { readFileSync } from 'node:fs';
import { expect, test, type BrowserContextOptions, type Page } from '@playwright/test';
import { completeSignIn, expectAccessible, signIn, totp } from './support';

const { run, owner } = JSON.parse(
  readFileSync(new URL('../test-results-run.json', import.meta.url), 'utf8'),
) as {
  run: string;
  owner: string;
};
const employee = `employee-${run}@e2e.example`;
const MAILPIT = process.env.MAILPIT_URL ?? 'http://127.0.0.1:8025';
const GLOBEX = 'http://globex.bloomonn.localhost:3000';

async function invitationLink(to: string): Promise<string> {
  for (let attempt = 0; attempt < 40; attempt++) {
    const search = await fetch(
      `${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${to}" subject:invited`)}&limit=1`,
    );
    const { messages } = (await search.json()) as { messages: { ID: string }[] };
    if (messages[0]) {
      const message = (await (
        await fetch(`${MAILPIT}/api/v1/message/${messages[0].ID}`)
      ).json()) as { Text: string };
      const link = /(https?:\/\/\S+\/invitations\/accept\?token=[A-Za-z0-9_-]+)/.exec(
        message.Text,
      )?.[1];
      if (link) return link;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`no invitation for ${to}`);
}

async function navLinks(page: Page) {
  return page.getByRole('navigation', { name: 'Main' }).getByRole('link').allTextContents();
}

test.describe.configure({ mode: 'serial' });

test('signed-out visitors land on an accessible sign-in page', async ({ page }) => {
  await page.goto('/settings/audit');
  await expect(page).toHaveURL(/\/sign-in\?next=%2Fsettings%2Faudit/);
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expectAccessible(page);
});

test('an unknown email gets the same answer as a known one', async ({ page }) => {
  await page.goto('/sign-in');
  await page.getByLabel('Work email').fill(`nobody-${run}@e2e.example`);
  await page.getByRole('button', { name: 'Email me a code' }).click();
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
});

test.describe('owner', () => {
  let page: Page;
  test.beforeAll(async ({ browser }, info) => {
    page = await (await browser.newContext(info.project.use as BrowserContextOptions)).newPage();
  });
  test.afterAll(async () => page.context().close());

  test('admin access waits for a second factor', async () => {
    await signIn(page, owner);
    await expect(page.getByRole('heading', { name: /Noor/ })).toBeVisible();
    await expect(page.getByText('Your administrator access is paused')).toBeVisible();
    expect(await navLinks(page)).toEqual(['Home']);
    await expectAccessible(page);
  });

  test('enrols an authenticator app, saves backup codes and gets admin access', async () => {
    await page.getByRole('link', { name: 'Verify now' }).first().click();
    await expect(page.getByRole('heading', { name: 'Add a second step to sign-in' })).toBeVisible();
    await expectAccessible(page);
    await page.getByRole('button', { name: 'Set up authenticator app' }).click();
    await expect(
      page.getByRole('img', { name: 'QR code for your authenticator app' }),
    ).toBeVisible();
    await page.getByText("Can't scan? Enter this key instead").click();
    const secret = (await page.locator('details code').textContent()) ?? '';
    await expectAccessible(page);
    await page.getByLabel('6-digit code from your app').fill(totp(secret));
    await page.getByRole('button', { name: 'Turn on two-step sign-in' }).click();
    await expect(page.getByRole('heading', { name: 'Save your backup codes' })).toBeVisible();
    await expectAccessible(page);
    await page.getByRole('button', { name: "I've saved them" }).click();

    await expect(page.getByText('Two-step verified')).toBeVisible();
    await expect(page.getByText('Your administrator access is paused')).toHaveCount(0);
    expect(await navLinks(page)).toEqual([
      'Home',
      'Invite people',
      'Plan and billing',
      'Audit log',
    ]);
  });

  test('switches between organisations', async () => {
    await page.getByRole('button', { name: 'Switch organisation' }).click();
    const menu = page.getByRole('menu');
    await expect(menu.getByRole('menuitem', { name: 'Acme Manufacturing' })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: 'Globex Europe' })).toHaveAttribute(
      'href',
      GLOBEX,
    );
    await expectAccessible(page, '[role="menu"]');
    await page.keyboard.press('Escape');
  });

  test('previews a bigger plan without changing it', async () => {
    await page.getByRole('link', { name: 'Plan and billing' }).click();
    await expect(page.getByRole('heading', { name: 'Plan and billing' })).toBeVisible();
    await expect(page.getByText('Demo Complete', { exact: true })).toBeVisible();
    await expect(page.getByText('No invoices yet')).toBeVisible();
    await expectAccessible(page);
    await page.getByRole('button', { name: 'Change plan or seats' }).click();
    const dialog = page.getByRole('dialog', { name: 'Change plan or seats' });
    await dialog.getByLabel('Seats').fill('40');
    await expect(dialog.getByText('₹10,000.00')).toBeVisible();
    await expectAccessible(page, 'dialog');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(page.getByText('25 seats')).toBeVisible();
  });

  test('invites an employee', async () => {
    await page.getByRole('link', { name: 'Invite people' }).click();
    await expect(page.getByRole('heading', { name: 'Invite people' })).toBeVisible();
    await expectAccessible(page);
    await page.getByLabel('Work email').fill(employee);
    await page.getByRole('button', { name: 'Send invitation' }).click();
    await expect(page.getByText(`${employee} will get an email`)).toBeVisible();
  });

  test('reads and verifies the audit log', async () => {
    await page.getByRole('link', { name: 'Audit log' }).click();
    await expect(page.getByRole('heading', { name: 'Audit log' })).toBeVisible();
    // Events reach the audit log through the outbox and Kafka, so the newest can take a moment.
    await expect(async () => {
      await page.getByRole('button', { name: 'Refresh' }).click();
      await expect(
        page.getByRole('cell', { name: 'identity.invitation.created' }).first(),
      ).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 20_000 });
    await page.getByRole('button', { name: 'Verify integrity' }).click();
    await expect(page.getByText('The audit log is intact')).toBeVisible();
    await expectAccessible(page);
  });

  test('signs out', async () => {
    await page.getByRole('button', { name: /^Account menu/ }).click();
    await page.getByRole('menuitem', { name: 'Sign out' }).click();
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    await page.goto('/');
    await expect(page).toHaveURL(/\/sign-in/);
  });
});

test.describe('employee', () => {
  let page: Page;
  test.beforeAll(async ({ browser }, info) => {
    page = await (await browser.newContext(info.project.use as BrowserContextOptions)).newPage();
  });
  test.afterAll(async () => page.context().close());

  test('accepts the invitation and sees only their own workspace', async () => {
    const link = await invitationLink(employee);
    await page.goto(link);
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    await completeSignIn(page, employee);

    await expect(page.getByText("You're signed in to Acme Manufacturing.")).toBeVisible();
    await expect(page.getByText('Employee', { exact: true })).toBeVisible();
    expect(await navLinks(page)).toEqual(['Home']);
  });

  test('is refused admin pages', async () => {
    await page.goto('/settings/audit');
    await expect(
      page.getByRole('heading', { name: "You don't have access to the audit log" }),
    ).toBeVisible();
    await expectAccessible(page);
  });

  test('cannot reach another organisation', async () => {
    await page.goto(`${GLOBEX}/`);
    // The session cookie belongs to Acme's address, so Globex asks for sign-in; signing in there
    // does not make them a member.
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    await completeSignIn(page, employee);
    await expect(
      page.getByRole('heading', { name: 'You are not a member of this organisation' }),
    ).toBeVisible();
    await expectAccessible(page);
  });
});

test('@mobile sign-in works on a phone-sized screen', async ({ page }) => {
  await page.goto('/sign-in');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expectAccessible(page);
});
