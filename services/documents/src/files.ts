/**
 * Which files may be stored, and a check that the bytes really are what the upload claimed
 * (a renamed executable is refused even if clamd does not know it).
 */
const ZIP = [0x50, 0x4b, 0x03, 0x04];

const TYPES: Record<string, { extensions: string[]; matches: (head: Buffer) => boolean }> = {
  'application/pdf': {
    extensions: ['pdf'],
    matches: (h) => startsWith(h, [0x25, 0x50, 0x44, 0x46, 0x2d]),
  },
  'image/png': {
    extensions: ['png'],
    matches: (h) => startsWith(h, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  },
  'image/jpeg': { extensions: ['jpg', 'jpeg'], matches: (h) => startsWith(h, [0xff, 0xd8, 0xff]) },
  'image/webp': {
    extensions: ['webp'],
    matches: (h) =>
      startsWith(h, [0x52, 0x49, 0x46, 0x46]) && h.subarray(8, 12).toString('latin1') === 'WEBP',
  },
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': {
    extensions: ['docx'],
    matches: (h) => startsWith(h, ZIP),
  },
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': {
    extensions: ['xlsx'],
    matches: (h) => startsWith(h, ZIP),
  },
  'text/csv': { extensions: ['csv'], matches: isText },
  'text/plain': { extensions: ['txt'], matches: isText },
};

/** Bytes needed to check any allowed type. */
export const SNIFF_BYTES = 512;

function startsWith(head: Buffer, signature: number[]): boolean {
  return signature.every((byte, index) => head[index] === byte);
}

/** Text files: no NUL or other control bytes apart from tab, line feed, form feed and return. */
function isText(head: Buffer): boolean {
  return head.every(
    (byte) => byte >= 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0c || byte === 0x0d,
  );
}

export function isAllowedContentType(contentType: string): boolean {
  return Object.hasOwn(TYPES, contentType);
}

/** The file name's extension must fit the declared type. */
export function extensionMatches(fileName: string, contentType: string): boolean {
  const extension = fileName.toLowerCase().split('.').pop() ?? '';
  return TYPES[contentType]?.extensions.includes(extension) ?? false;
}

export function contentMatches(contentType: string, head: Buffer): boolean {
  return TYPES[contentType]?.matches(head) ?? false;
}

/** 1 to 255 characters, no path separators or control characters. */
export function isValidFileName(fileName: string): boolean {
  return (
    fileName.length >= 1 &&
    fileName.length <= 255 &&
    ![...fileName].some(
      (c) => c === '/' || c === '\\' || c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f,
    ) &&
    fileName !== '.' &&
    fileName !== '..'
  );
}
