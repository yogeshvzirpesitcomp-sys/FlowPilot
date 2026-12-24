import type { NextConfig } from 'next';

const backend = (process.env.BACKEND_URL ?? 'http://127.0.0.1:4000').replace(/\/$/, '');

const config: NextConfig = {
  poweredByHeader: false,
  // The browser only ever talks to this origin, so auth cookies stay first-party.
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${backend}/api/:path*` }];
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        ],
      },
    ];
  },
};

export default config;
