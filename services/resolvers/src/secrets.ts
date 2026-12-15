import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';

const client = new SecretsManagerClient({});
const cache = new Map<string, Promise<string>>();

/** Fetches a secret string once per warm Lambda container. */
export function getSecretString(arn: string): Promise<string> {
  let p = cache.get(arn);
  if (!p) {
    p = client
      .send(new GetSecretValueCommand({ SecretId: arn }))
      .then((r) => {
        if (!r.SecretString) throw new Error('Secret has no string value');
        return r.SecretString;
      })
      .catch((e) => {
        cache.delete(arn); // do not cache failures
        throw e;
      });
    cache.set(arn, p);
  }
  return p;
}

export async function getSecretJson<T>(arn: string): Promise<T> {
  return JSON.parse(await getSecretString(arn)) as T;
}
