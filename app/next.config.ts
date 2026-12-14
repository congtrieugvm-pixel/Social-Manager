import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // OAuth discovery for MCP clients (claude.ai "Connect"): RFC 9728 / 8414 well-known documents,
  // also the path-suffixed forms (/.well-known/oauth-protected-resource/api/mcp).
  async rewrites() {
    return [
      { source: "/.well-known/oauth-protected-resource", destination: "/api/mcp-oauth/resource-metadata" },
      { source: "/.well-known/oauth-protected-resource/:path*", destination: "/api/mcp-oauth/resource-metadata" },
      { source: "/.well-known/oauth-authorization-server", destination: "/api/mcp-oauth/server-metadata" },
      { source: "/.well-known/oauth-authorization-server/:path*", destination: "/api/mcp-oauth/server-metadata" },
      { source: "/.well-known/openid-configuration", destination: "/api/mcp-oauth/server-metadata" },
    ];
  },
  async headers() {
    return [
      {
        source: "/downloads/extensions/:path*",
        headers: [
          { key: "Cache-Control", value: "public, max-age=0, must-revalidate" },
          { key: "X-Content-Type-Options", value: "nosniff" },
        ],
      },
      {
        source: "/downloads/extensions/:file.zip",
        headers: [
          { key: "Content-Type", value: "application/zip" },
          { key: "Content-Disposition", value: "attachment" },
        ],
      },
    ];
  },
  serverExternalPackages: [
    "better-sqlite3",
    "@tobyg74/tiktok-api-dl",
    "playwright",
    "playwright-core",
  ],
  // Keep these out of the server function bundle that opennextjs builds for
  // Cloudflare Workers. better-sqlite3 has a native .node binding that
  // crashes V8 isolates; playwright requires a Chromium binary that doesn't
  // ship in the Workers runtime. Both are accessed only on Node (local dev)
  // via the runtime DB proxy + edge guards in `hotmail-login.ts`.
  outputFileTracingExcludes: {
    "*": [
      "node_modules/better-sqlite3/**",
      "node_modules/playwright/**",
      "node_modules/playwright-core/**",
      "node_modules/@tobyg74/**",
    ],
  },
  // Force-include Next's compiled runtime files in the trace. Without this,
  // opennextjs's CF Worker bundle treats `next/dist/compiled/next-server/
  // app-page-turbo.runtime.prod.js` as external and the Worker fails at
  // runtime with "Cannot read properties of undefined (reading 'require')"
  // because Workers can't load externals via require().
  outputFileTracingIncludes: {
    "*": [
      "node_modules/next/dist/compiled/next-server/**",
    ],
  },
  // Webpack 5 doesn't natively resolve `node:` prefixed imports — mark them
  // as runtime externals (CF Workers' nodejs_compat flag provides the real
  // modules at runtime). Without this, `import { createRequire } from
  // "node:module"` (used in the DB proxy) fails the build.
  webpack: (config, { isServer }) => {
    if (isServer) {
      const externals = config.externals as unknown[];
      externals.push(({ request }: { request?: string }, callback: (err?: unknown, result?: string) => void) => {
        if (request && request.startsWith("node:")) {
          return callback(undefined, "commonjs " + request);
        }
        callback();
      });
    }
    return config;
  },
};

export default nextConfig;
