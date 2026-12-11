// The Windows program ("Social Manager Browser") users download — the latest official release,
// published on GitHub Releases (the ZIP is ~46 MB, too big for Worker static assets).
// Release steps: bump VERSION in browser-agent/src/main.ts → `npm run package` in browser-agent →
// `gh release create browser-v<version> dist/social-manager-browser-<version>-win-x64.zip …` →
// update the values below (version, size, sha256, date) and deploy.
export const AGENT_RELEASE = {
  version: '1.0.34',
  url: 'https://github.com/congtrieugvm-pixel/Social-Manager/releases/download/browser-v1.0.34/social-manager-browser-1.0.34-win-x64.zip',
  page: 'https://github.com/congtrieugvm-pixel/Social-Manager/releases/tag/browser-v1.0.34',
  size: 46009436,
  sha256: 'd79095ffffff9df42117bab4a3dffc94f100da27a0c592e3d466277bcd0c2f73',
  date: '2026-12-11',
} as const;

/** True if a machine's reported version is older than the latest release. */
export function agentOutdated(version: string | null | undefined): boolean {
  const parse = (v: string) => v.split('.').map(n => Number(n) || 0);
  if (!version || !/^\d+\.\d+\.\d+$/.test(version)) return false;
  const [a, b] = [parse(version), parse(AGENT_RELEASE.version)];
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i];
  return false;
}
