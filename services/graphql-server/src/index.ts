import { createServer } from 'node:http';
import { createSchema, createYoga } from 'graphql-yoga';
import pg from 'pg';
import { keyMatches } from './auth.js';

const required = (n: string) => {
  const v = process.env[n];
  if (!v) throw new Error(`Missing env var ${n}`);
  return v;
};

// All of these are injected by ECS from AWS Secrets Manager - nothing is baked into the image.
const INTERNAL_KEY = required('INTERNAL_API_KEY');
const pool = new pg.Pool({
  // Analytics-style reads go to the read replica when one exists.
  host: process.env.DB_READ_HOST || required('DB_HOST'),
  port: Number(process.env.DB_PORT ?? 5432),
  user: required('DB_USER'),
  password: required('DB_PASSWORD'),
  database: required('DB_NAME'),
  max: 5,
  connectionTimeoutMillis: 5_000,
  ssl: { rejectUnauthorized: false },
});

const STATS_SQL = `
  SELECT count(*)::int                                           AS total,
         count(*) FILTER (WHERE status = 'TODO')::int            AS todo,
         count(*) FILTER (WHERE status = 'IN_PROGRESS')::int     AS "inProgress",
         count(*) FILTER (WHERE status = 'DONE')::int            AS done,
         COALESCE(EXTRACT(EPOCH FROM avg(now() - created_at)) / 3600, 0)::float AS "avgAgeHours"
  FROM tasks`;

const yoga = createYoga({
  graphqlEndpoint: '/graphql',
  landingPage: false,
  maskedErrors: true,
  schema: createSchema({
    typeDefs: /* GraphQL */ `
      type TaskStats {
        total: Int!
        todo: Int!
        inProgress: Int!
        done: Int!
        avgAgeHours: Float!
      }
      type Query {
        taskStats: TaskStats!
      }
    `,
    resolvers: {
      Query: {
        taskStats: async () => {
          try {
            const { rows } = await pool.query(STATS_SQL);
            return rows[0];
          } catch (e) {
            // 42P01 = table not created yet (no mutation has run); report an empty board.
            if ((e as { code?: string }).code === '42P01') {
              return { total: 0, todo: 0, inProgress: 0, done: 0, avgAgeHours: 0 };
            }
            throw e;
          }
        },
      },
    },
  }),
});

const server = createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'content-type': 'text/plain' }).end('ok');
    return;
  }
  const header = req.headers['x-internal-key'];
  if (!keyMatches(Array.isArray(header) ? header[0] : header, INTERNAL_KEY)) {
    res.writeHead(401, { 'content-type': 'text/plain' }).end('unauthorized');
    return;
  }
  yoga(req, res);
});

const port = Number(process.env.PORT ?? 3000);
server.listen(port, () => console.log(JSON.stringify({ msg: 'graphql-server listening', port })));

// Graceful shutdown so ECS rolling deployments / scale-in do not drop requests.
for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, () => {
    server.close(() => pool.end().finally(() => process.exit(0)));
    setTimeout(() => process.exit(1), 10_000).unref();
  });
}
