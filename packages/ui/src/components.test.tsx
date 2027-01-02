import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  Alert,
  Avatar,
  Badge,
  Button,
  Card,
  Dialog,
  Field,
  Logo,
  SelectField,
  StateView,
} from './index.js';

afterEach(cleanup);

async function expectAccessible(container: HTMLElement) {
  // Colour contrast is checked on the tokens and in the browser tests; jsdom has no layout.
  const result = await axe.run(container, { rules: { 'color-contrast': { enabled: false } } });
  expect(result.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

describe('Button', () => {
  it('is a real button, defaults to type=button and reports busy state', async () => {
    const onClick = vi.fn();
    const { container, rerender } = render(<Button onClick={onClick}>Save</Button>);
    const button = screen.getByRole('button', { name: 'Save' });
    expect(button.getAttribute('type')).toBe('button');
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledOnce();
    rerender(<Button loading>Save</Button>);
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect((button as HTMLButtonElement).disabled).toBe(true);
    await expectAccessible(container);
  });

  it('can style a link', () => {
    render(
      <Button asChild variant="secondary">
        <a href="/x">Go</a>
      </Button>,
    );
    expect(screen.getByRole('link', { name: 'Go' }).className).toContain('border');
  });
});

describe('Field', () => {
  it('labels the input and links hint and error', async () => {
    const { container } = render(
      <Field label="Work email" hint="Use your company address" error="Enter a valid email" />,
    );
    const input = screen.getByLabelText('Work email');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    const described = (input.getAttribute('aria-describedby') ?? '').split(' ');
    expect(described).toHaveLength(2);
    expect(described.map((id) => document.getElementById(id)?.textContent)).toEqual([
      'Use your company address',
      'Enter a valid email',
    ]);
    await expectAccessible(container);
  });
});

describe('SelectField', () => {
  it('labels the select and links its error', async () => {
    const { container } = render(
      <SelectField label="Plan" error="Choose a plan">
        <option value="a">Starter</option>
      </SelectField>,
    );
    const select = screen.getByLabelText('Plan');
    expect(select.getAttribute('aria-invalid')).toBe('true');
    expect(select.getAttribute('aria-describedby')).toMatch(/-error$/);
    await expectAccessible(container);
  });
});

describe('Dialog', () => {
  it('opens as a named modal and asks to close on Escape and on the button', async () => {
    // jsdom has no showModal; the browser tests cover focus.
    HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) {
      this.open = true;
    });
    HTMLDialogElement.prototype.close = vi.fn();
    const onClose = vi.fn();
    const { container } = render(
      <Dialog open onClose={onClose} title="Suspend Acme" description="People lose access.">
        <Button>Suspend</Button>
      </Dialog>,
    );
    const dialog = screen.getByRole('dialog', { name: 'Suspend Acme' });
    expect(HTMLDialogElement.prototype.showModal).toHaveBeenCalledOnce();
    fireEvent(dialog, new Event('cancel', { cancelable: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(2);
    await expectAccessible(container);
  });
});

describe('feedback components', () => {
  it('announces errors assertively and other tones politely', async () => {
    const { container } = render(
      <>
        <Alert tone="danger" title="Could not sign in">
          Check the code and try again.
        </Alert>
        <Alert tone="success" title="Invitation sent" />
      </>,
    );
    expect(screen.getByRole('alert').textContent).toContain('Could not sign in');
    expect(screen.getByRole('status').textContent).toContain('Invitation sent');
    await expectAccessible(container);
  });

  it.each(['loading', 'empty', 'error', 'denied'] as const)(
    'renders the %s state accessibly',
    async (state) => {
      const { container } = render(
        <StateView state={state} title={`State ${state}`} description="More detail" />,
      );
      expect(container.textContent).toContain(`State ${state}`);
      await expectAccessible(container);
    },
  );
});

describe('display components', () => {
  it('renders logo, avatar, badge and card accessibly', async () => {
    const { container } = render(
      <Card>
        <Logo assetBase="/brand" />
        <Avatar name="Asha Verma" />
        <span>Asha Verma</span>
        <Badge tone="success">Approved</Badge>
      </Card>,
    );
    expect(screen.getByRole('img', { name: 'Bloomonn' })).toBeTruthy();
    expect(container.textContent).toContain('AV');
    await expectAccessible(container);
  });
});
