import { readFileSync } from 'node:fs';
import { expect, test, type BrowserContextOptions, type Page } from '@playwright/test';
import { completeSignIn, enrolAuthenticator, expectAccessible, signIn } from './support';

/**
 * The life of a customer: an operator creates a plan, sets the organisation up and its owner signs
 * in, sees the invoice and adds seats; the operator records the payment and suspends access.
 */
const { run, owner, operator } = JSON.parse(
  readFileSync(new URL('../test-results-run.json', import.meta.url), 'utf8'),
) as { run: string; owner: string; operator: string };
const CONSOLE = process.env.E2E_CONSOLE_URL ?? 'http://console.bloomonn.localhost:3100';
const organisation = `Kaveri Textiles ${run}`;
const slug = `kaveri-textiles-${run}`;
const workspace = `http://${slug}.bloomonn.localhost:3000`;
const customer = `meera-${run}@kaveri.example`;
const plan = `E2E plan ${run}`;

test.describe.configure({ mode: 'serial' });

let staff: Page;
let client: Page;
test.beforeAll(async ({ browser }, info) => {
  const options = info.project.use as BrowserContextOptions;
  staff = await (await browser.newContext({ ...options, baseURL: CONSOLE })).newPage();
  client = await (await browser.newContext({ ...options, baseURL: workspace })).newPage();
});
test.afterAll(async () => {
  await staff.context().close();
  await client.context().close();
});

test('a customer account cannot open the console', async ({ browser }, info) => {
  const context = await browser.newContext({
    ...(info.project.use as BrowserContextOptions),
    baseURL: CONSOLE,
  });
  const page = await context.newPage();
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Operator sign-in' })).toBeVisible();
  await expectAccessible(page);
  await completeSignIn(page, owner);
  await expect(
    page.getByRole('heading', { name: 'This console is for Bloomonn operators' }),
  ).toBeVisible();
  await expectAccessible(page);
  await context.close();
});

test('an operator needs a second factor before anything opens', async () => {
  await staff.goto('/');
  await expect(staff.getByRole('heading', { name: 'Operator sign-in' })).toBeVisible();
  await completeSignIn(staff, operator);
  await expect(staff.getByRole('heading', { name: 'Add a second step to sign-in' })).toBeVisible();
  await enrolAuthenticator(staff);
  await expect(staff.getByRole('heading', { name: 'Organisations' })).toBeVisible();
  await expect(staff.getByRole('link', { name: 'Acme Manufacturing' })).toBeVisible();
  await expectAccessible(staff);
});

test('creates a plan', async () => {
  await staff.getByRole('link', { name: 'Plans' }).click();
  await staff.getByRole('link', { name: 'New plan' }).click();
  await staff.getByLabel('Name').fill(plan);
  await staff.getByLabel('Status').selectOption('active');
  await staff.getByLabel('INR Per month').fill('1.999');
  await staff.getByRole('button', { name: 'Save plan' }).click();
  await expect(staff.getByText('Enter an amount such as 199 or 199.50')).toBeVisible();
  await staff.getByLabel('INR Per month').fill('199.50');
  await staff.getByRole('button', { name: 'Save plan' }).click();
  await expect(staff.getByText('Choose at least one module')).toBeVisible();
  await expectAccessible(staff);
  await staff.getByLabel('People & Core HR').check();
  await staff.getByLabel('Leave & Absence').check();
  await staff.getByRole('button', { name: 'Save plan' }).click();
  await expect(staff.getByRole('heading', { name: plan })).toBeVisible();
  await expectAccessible(staff);
});

test('sets up an organisation', async () => {
  await staff.getByRole('link', { name: 'Organisations' }).click();
  await staff.getByRole('link', { name: 'New organisation' }).click();
  await staff.getByLabel('Name', { exact: true }).fill(organisation);
  await expect(staff.getByLabel('Address')).toHaveValue(slug);
  await staff.getByLabel('Full name').fill('Meera Iyer');
  await staff.getByLabel('Plan', { exact: true }).selectOption({ label: plan });
  await staff.getByLabel('Seats').fill('10');
  await staff.getByLabel('Free trial').selectOption('0');
  await staff.getByRole('button', { name: 'Create organisation' }).click();
  await expect(staff.getByText('Enter a valid email address')).toBeVisible();
  await expectAccessible(staff);
  await staff.getByLabel('Work email').fill(customer);
  await staff.getByRole('button', { name: 'Create organisation' }).click();

  await expect(staff.getByRole('heading', { name: organisation })).toBeVisible();
  await expect(staff.getByText('Active', { exact: true }).first()).toBeVisible({ timeout: 20_000 });
  await expect(staff.getByText('₹199.50 per seat, per month')).toBeVisible();
  await expect(staff.getByRole('cell', { name: '₹1,995.00' })).toBeVisible();
  await expectAccessible(staff);
});

test('the owner signs in, sees the invoice and adds seats', async () => {
  await signIn(client, customer);
  await client.getByRole('link', { name: 'Verify now' }).first().click();
  await enrolAuthenticator(client);
  await client.getByRole('link', { name: 'Plan and billing' }).click();
  await expect(client.getByText('10 seats')).toBeVisible();
  await client.getByRole('button', { name: 'Change plan or seats' }).click();
  await client.getByRole('dialog').getByLabel('Seats').fill('12');
  await client.getByRole('button', { name: 'Confirm change' }).click();
  await expect(client.getByText('12 seats')).toBeVisible();

  await client.getByRole('link', { name: 'View the invoice' }).click();
  await expect(client.getByText('₹399.00').first()).toBeVisible();
  await expect(client.getByText('To pay this invoice, contact Bloomonn')).toBeVisible();
  await expectAccessible(client);

  await client.getByRole('link', { name: 'All invoices' }).click();
  await client.getByRole('button', { name: 'Edit' }).click();
  await client.getByLabel('Address', { exact: true }).fill('14 Anna Salai');
  await client.getByLabel('City').fill('Chennai');
  await expectAccessible(client, 'dialog');
  await client.getByRole('button', { name: 'Save details' }).click();
  await expect(client.getByText('14 Anna Salai, Chennai, India')).toBeVisible();
});

test('billing staff record a transfer and add a module', async () => {
  await staff.reload();
  await staff
    .getByRole('row', { name: /₹1,995\.00/ })
    .getByRole('link')
    .click();
  await staff.getByRole('button', { name: 'Record bank transfer' }).click();
  await staff.getByLabel('Bank reference').fill(`UTR-${run}`);
  await expectAccessible(staff, 'dialog');
  await staff.getByRole('button', { name: 'Record ₹1,995.00' }).click();
  await expect(staff.getByText('Payment recorded. The invoice is paid.')).toBeVisible();
  await expectAccessible(staff);

  await staff.getByRole('link', { name: 'Back to the organisation' }).click();
  await staff.getByRole('button', { name: 'Add exception' }).click();
  await staff.getByLabel('Module', { exact: true }).selectOption({ label: 'Reporting Studio' });
  await staff.getByLabel('Reason').fill('Pilot until the next release');
  await staff.getByRole('button', { name: 'Save exception' }).click();
  await expect(staff.getByText('Exceptions to the plan')).toBeVisible();
});

test('suspending closes the workspace and reactivating opens it', async () => {
  await staff.getByRole('button', { name: 'Suspend' }).click();
  await staff.getByLabel('Reason').fill('Customer asked for a pause');
  await staff.getByRole('button', { name: 'Suspend organisation' }).click();
  await expect(staff.getByText('Suspended: nobody in this organisation can sign in')).toBeVisible();
  await expectAccessible(staff);
  await client.goto('/settings/billing');
  await expect(client.getByRole('heading', { name: 'Plan and billing' })).toHaveCount(0);

  await staff.getByRole('button', { name: 'Reactivate' }).click();
  await staff.getByLabel('Reason').fill('Pause is over');
  await staff.getByRole('button', { name: 'Reactivate organisation' }).click();
  await expect(staff.getByText('The organisation is active again')).toBeVisible();
  await client.goto('/settings/billing');
  await expect(client.getByRole('heading', { name: 'Plan and billing' })).toBeVisible();
});

test('the console and billing pages fit a phone', async () => {
  for (const page of [staff, client]) {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Invoices' })).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    await expectAccessible(page);
  }
});
