export interface AppConfig {
  region: string;
  graphqlEndpoint: string;
  userPoolId: string;
  userPoolClientId: string;
}

/**
 * Runtime config is written to /config.json by the CDK deployment (never cached),
 * so the same build artifact works in every environment and no secrets are built in.
 * For local dev, create frontend/public/config.json with the stack outputs.
 */
export async function loadConfig(): Promise<AppConfig> {
  const res = await fetch('/config.json', { cache: 'no-store' });
  if (!res.ok) throw new Error(`Could not load /config.json (${res.status})`);
  return (await res.json()) as AppConfig;
}
