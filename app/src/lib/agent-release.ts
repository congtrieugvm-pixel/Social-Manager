// The Windows program ("Social Manager Browser") users download — the latest official release,
// published on GitHub Releases (the ZIP is ~46 MB, too big for Worker static assets).
// Release steps: bump VERSION in browser-agent/src/main.ts → `npm run package` in browser-agent →
// `gh release create browser-v<version> dist/social-manager-browser-<version>-win-x64.zip …` →
// update the values below (version, size, sha256, date) and deploy.
export const AGENT_RELEASE = {
  version: '1.0.35',
  url: 'https://github.com/congtrieugvm-pixel/Social-Manager/releases/download/browser-v1.0.35/social-manager-browser-1.0.35-win-x64.zip',
  page: 'https://github.com/congtrieugvm-pixel/Social-Manager/releases/tag/browser-v1.0.35',
  size: 46015314,
  sha256: '9e1e06c8201d26c5e64c4021b1e3c61a0e8c563f9f7c2c8f1111c2cb37de6d6a',
  date: '2026-12-15',
} as const;

/** True if a machine's reported version is older than the latest release. */
export function agentOutdated(version: string | null | undefined): boolean {
  const parse = (v: string) => v.split('.').map(n => Number(n) || 0);
  if (!version || !/^\d+\.\d+\.\d+$/.test(version)) return false;
  const [a, b] = [parse(version), parse(AGENT_RELEASE.version)];
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i];
  return false;
}
