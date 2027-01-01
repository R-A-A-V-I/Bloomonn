/**
 * Data regions that are live (ADR-0007). A region is added here only once its storage bucket and
 * KMS key exist (ADR-0009). Tenants, legal entities and branches may only be placed in these.
 */
export const DATA_REGIONS = ['ap-south-1'] as const;

export type DataRegion = (typeof DATA_REGIONS)[number];

export function isDataRegion(value: string): value is DataRegion {
  return (DATA_REGIONS as readonly string[]).includes(value);
}
