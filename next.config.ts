import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');

/** Host (inkl. Port) der öffentlichen URL – für den Origin-Vergleich der Server Actions. */
function baseUrlHost(): string[] {
  const raw = process.env.BASE_URL;
  if (!raw) return [];
  try {
    return [new URL(raw).host];
  } catch {
    return [];
  }
}

const nextConfig: NextConfig = {
  output: 'standalone',
  poweredByHeader: false,
  reactStrictMode: true,
  transpilePackages: ['@zorma-ipam/updater-contract'],
  // Native bzw. nicht bündelbare Pakete bleiben externe Node-Module.
  serverExternalPackages: ['mysql2', '@node-rs/argon2', 'pino', 'nodemailer'],
  // Migrationen und Betriebs-Skripte gehören ins Standalone-Artefakt (→ B5, Updater-Job).
  outputFileTracingIncludes: {
    '/*': ['./drizzle/**/*', './scripts/**/*'],
  },
  // Statische Sicherheits-Header; CSP mit Nonce setzt AP-B1 in `src/proxy.ts`.
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Referrer-Policy', value: 'same-origin' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
        ],
      },
    ];
  },
  experimental: {
    serverActions: {
      allowedOrigins: baseUrlHost(),
      bodySizeLimit: '6mb', // CSV-Import bis 5 MB (A §3.6)
    },
  },
  turbopack: {
    rules: {
      '*.css': {
        loaders: ['@tailwindcss/turbopack'],
        as: '*.css',
      },
    },
  },
};

export default withNextIntl(nextConfig);
