import type { Metadata } from 'next';
import { Hanken_Grotesk } from 'next/font/google';
import { Providers } from '@/components/providers';
import './globals.css';

const hanken = Hanken_Grotesk({ subsets: ['latin'], variable: '--font-hanken' });

export const metadata: Metadata = {
  title: { default: 'FlowPilot: website audits that tell you what to fix', template: '%s | FlowPilot' },
  description:
    'FlowPilot audits your website on a schedule and tells you in plain English what to update for SEO, speed, accessibility and content.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={hanken.variable}>
      <body className="font-sans">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
