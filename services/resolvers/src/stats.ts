import { getSecretString } from './secrets';
import type { AppSyncEvent } from './types';

const QUERY = `query { taskStats { total todo inProgress done avgAgeHours } }`;

/**
 * Lambda #3 - bridge to the PRIVATE GraphQL server on ECS Fargate.
 * The Lambda runs in the VPC and calls the internal ALB; the shared key lives in Secrets Manager.
 */
export const handler = async (event: AppSyncEvent) => {
  if (event.info.fieldName !== 'taskStats') throw new Error(`Unsupported field: ${event.info.fieldName}`);

  const url = process.env.GRAPHQL_SERVER_URL;
  const keyArn = process.env.INTERNAL_KEY_SECRET_ARN;
  if (!url || !keyArn) throw new Error('GRAPHQL_SERVER_URL / INTERNAL_KEY_SECRET_ARN not configured');

  const res = await fetch(`${url}/graphql`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-internal-key': await getSecretString(keyArn) },
    body: JSON.stringify({ query: QUERY }),
    signal: AbortSignal.timeout(8_000),
  });
  if (!res.ok) throw new Error(`GraphQL server responded ${res.status}`);

  const body = (await res.json()) as { data?: { taskStats?: unknown }; errors?: { message: string }[] };
  if (body.errors?.length) throw new Error(body.errors[0].message);
  if (!body.data?.taskStats) throw new Error('Empty response from GraphQL server');
  return body.data.taskStats;
};
