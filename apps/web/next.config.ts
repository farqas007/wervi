import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  transpilePackages: ['@wervi/shared'],
  typedRoutes: true,
  images: {
    remotePatterns: [
      { protocol: 'https', hostname: '*.r2.cloudflarestorage.com' },
      { protocol: 'https', hostname: 'avatars.githubusercontent.com' },
    ],
  },
  headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'X-Frame-Options', value: 'DENY' },
        ],
      },
    ];
  },
};

export default nextConfig;

// Integrates the local `next dev` server with the OpenNext Cloudflare adapter so
// Cloudflare bindings and the Workers runtime are available in development.
// No-op outside dev; see https://opennext.js.org/cloudflare/get-started (step 12).
void import('@opennextjs/cloudflare').then((m) =>
  m.initOpenNextCloudflareForDev(),
);
