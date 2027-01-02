/** An address suggestion from an organisation's name: "Acme Foods Pvt. Ltd." → "acme-foods". */
const LEGAL_FORMS = /\b(pvt|private|ltd|limited|llp|llc|inc|corp|gmbh|plc|pte|co|company)\b/g;

export function suggestSlug(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[.']/g, '')
    .replace(LEGAL_FORMS, ' ')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
}
