import { emailButton, emailLayout, escapeHtml, type EmailMessage } from '@bloomonn/email';

export function signInCodeEmail(to: string, code: string, minutes: number): EmailMessage {
  return {
    to,
    subject: `${code} is your Bloomonn sign-in code`,
    text: `Your Bloomonn sign-in code is ${code}. It expires in ${minutes} minutes. If you did not try to sign in, you can ignore this email.`,
    html: emailLayout(
      'Your sign-in code',
      `<p style="font-size:32px;letter-spacing:6px;font-weight:700;margin:0 0 16px">${escapeHtml(code)}</p>
<p style="margin:0">It expires in ${minutes} minutes. If you did not try to sign in, you can ignore this email.</p>`,
    ),
  };
}

export function invitationEmail(
  to: string,
  organisation: string,
  link: string,
  days: number,
): EmailMessage {
  return {
    to,
    subject: `You're invited to ${organisation} on Bloomonn`,
    text: `You've been invited to join ${organisation} on Bloomonn. Accept within ${days} days: ${link}`,
    html: emailLayout(
      `Join ${escapeHtml(organisation)}`,
      `<p style="margin:0 0 16px">You've been invited to join ${escapeHtml(organisation)} on Bloomonn.</p>
${emailButton(link, 'Accept invitation')}
<p style="margin:0;font-size:13px">The link expires in ${days} days.</p>`,
    ),
  };
}

/** Sent once an organisation is ready, to the person who will run it. */
export function ownerWelcomeEmail(
  to: string,
  organisation: string,
  signInUrl: string,
): EmailMessage {
  return {
    to,
    subject: `${organisation} is ready on Bloomonn`,
    text: `${organisation} is set up on Bloomonn and you are its owner. Sign in with this email address: ${signInUrl}\n\nWe will email you a one-time code, then ask you to add an authenticator app to protect your owner access.`,
    html: emailLayout(
      `${escapeHtml(organisation)} is ready`,
      `<p style="margin:0 0 16px">Your organisation is set up on Bloomonn and you are its owner.</p>
${emailButton(signInUrl, 'Sign in')}
<p style="margin:0;font-size:13px">Use this email address. We will send you a one-time code, then ask you to add an authenticator app to protect your owner access.</p>`,
    ),
  };
}
