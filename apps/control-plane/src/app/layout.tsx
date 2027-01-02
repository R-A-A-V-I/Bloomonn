import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'Bloomonn console', template: '%s · Bloomonn console' },
  description: 'For Bloomonn operators.',
  icons: { icon: '/brand/favicon-32.png', apple: '/brand/apple-touch-icon.png' },
  robots: { index: false, follow: false },
};

export const viewport: Viewport = { themeColor: '#0B0D47' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
