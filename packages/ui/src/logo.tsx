import { cn } from './cn.js';

export interface LogoProps {
  /** Where the app serves this package's assets/ folder. */
  assetBase: string;
  variant?: 'wordmark' | 'icon';
  className?: string;
}

/**
 * The Bloomonn logo from the brand kit. The PNGs are cut from the brand sheet until vector masters
 * arrive from the designer; they are never redrawn.
 */
export function Logo({ assetBase, variant = 'wordmark', className }: LogoProps) {
  return variant === 'wordmark' ? (
    <img
      src={`${assetBase}/wordmark.png`}
      alt="Bloomonn"
      width={1038}
      height={192}
      className={cn('h-7 w-auto', className)}
    />
  ) : (
    <img
      src={`${assetBase}/icon-512.png`}
      alt="Bloomonn"
      width={512}
      height={512}
      className={cn('size-8', className)}
    />
  );
}
