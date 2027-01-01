import { describe, expect, it } from 'vitest';
import {
  contentMatches,
  extensionMatches,
  isAllowedContentType,
  isValidFileName,
} from './files.js';

describe('file checks', () => {
  it('allows only listed types with a matching extension', () => {
    expect(isAllowedContentType('application/pdf')).toBe(true);
    expect(isAllowedContentType('application/x-msdownload')).toBe(false);
    expect(isAllowedContentType('text/html')).toBe(false);
    expect(extensionMatches('Offer Letter.PDF', 'application/pdf')).toBe(true);
    expect(extensionMatches('photo.jpeg', 'image/jpeg')).toBe(true);
    expect(extensionMatches('invoice.exe', 'application/pdf')).toBe(false);
    expect(extensionMatches('noextension', 'text/plain')).toBe(false);
  });

  it('checks the bytes against the declared type', () => {
    expect(contentMatches('application/pdf', Buffer.from('%PDF-1.7\n'))).toBe(true);
    expect(contentMatches('application/pdf', Buffer.from('MZ\x90\x00'))).toBe(false);
    expect(
      contentMatches('image/png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])),
    ).toBe(true);
    expect(contentMatches('image/webp', Buffer.from('RIFF\x10\x00\x00\x00WEBPVP8 '))).toBe(true);
    expect(contentMatches('text/csv', Buffer.from('name,grade\nAsha,L3\n'))).toBe(true);
    expect(contentMatches('text/csv', Buffer.from('MZ\x00\x01binary'))).toBe(false);
    expect(
      contentMatches(
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14]),
      ),
    ).toBe(true);
  });

  it('rejects file names with paths or control characters', () => {
    expect(isValidFileName('Payslip March 2027.pdf')).toBe(true);
    expect(isValidFileName('../../etc/passwd')).toBe(false);
    expect(isValidFileName('a\\b.pdf')).toBe(false);
    expect(isValidFileName('bad\u0000.pdf')).toBe(false);
    expect(isValidFileName('')).toBe(false);
    expect(isValidFileName('x'.repeat(256))).toBe(false);
  });
});
