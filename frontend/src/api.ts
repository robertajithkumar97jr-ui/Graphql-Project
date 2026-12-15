import { generateClient } from 'aws-amplify/api';

export type TaskStatus = 'TODO' | 'IN_PROGRESS' | 'DONE';
export interface Task {
  id: string;
  title: string;
  description?: string | null;
  status: TaskStatus;
  owner: string;
  createdAt: string;
  updatedAt: string;
}
export interface TaskStats {
  total: number;
  todo: number;
  inProgress: number;
  done: number;
  avgAgeHours: number;
}

const TASK_FIELDS = 'id title description status owner createdAt updatedAt';

export const queries = {
  list: `query List { listTasks(limit: 100) { ${TASK_FIELDS} } }`,
  stats: `query Stats { taskStats { total todo inProgress done avgAgeHours } }`,
};
export const mutations = {
  create: `mutation Create($input: CreateTaskInput!) { createTask(input: $input) { ${TASK_FIELDS} } }`,
  update: `mutation Update($input: UpdateTaskInput!) { updateTask(input: $input) { ${TASK_FIELDS} } }`,
  remove: `mutation Delete($id: ID!) { deleteTask(id: $id) { id } }`,
};
export const subscriptions = [
  'subscription OnCreate { onCreateTask { id } }',
  'subscription OnUpdate { onUpdateTask { id } }',
  'subscription OnDelete { onDeleteTask { id } }',
];

// Amplify's fully-generic client types are very deep; we use plain string queries, so a
// minimal structural type keeps the compiler fast and the call sites simple.
interface LooseClient {
  graphql(options: { query: string; variables?: Record<string, unknown> }): unknown;
}

// Lazily created: Amplify must be configured (see main.tsx) before the client is used.
let client: LooseClient | undefined;
export const gql = (): LooseClient => (client ??= generateClient() as unknown as LooseClient);

export async function run<T>(query: string, variables?: Record<string, unknown>): Promise<T> {
  const res = (await gql().graphql({ query, variables })) as { data: T };
  return res.data;
}
