import { getPool } from './db';
import type { Task, TaskStatus } from './types';

interface TaskRow {
  id: string;
  title: string;
  description: string | null;
  status: TaskStatus;
  owner: string;
  created_at: Date;
  updated_at: Date;
}

export function toTask(r: TaskRow): Task {
  return {
    id: r.id,
    title: r.title,
    description: r.description,
    status: r.status,
    owner: r.owner,
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
  };
}

export async function getTask(id: string): Promise<Task | null> {
  const pool = await getPool();
  const { rows } = await pool.query<TaskRow>('SELECT * FROM tasks WHERE id = $1', [id]);
  return rows[0] ? toTask(rows[0]) : null;
}

export async function listTasks(status: TaskStatus | undefined, limit: number): Promise<Task[]> {
  const pool = await getPool();
  const { rows } = await pool.query<TaskRow>(
    `SELECT * FROM tasks WHERE ($1::text IS NULL OR status = $1) ORDER BY created_at DESC LIMIT $2`,
    [status ?? null, limit],
  );
  return rows.map(toTask);
}

export async function createTask(title: string, description: string | null, owner: string): Promise<Task> {
  const pool = await getPool();
  const { rows } = await pool.query<TaskRow>(
    'INSERT INTO tasks (title, description, owner) VALUES ($1, $2, $3) RETURNING *',
    [title, description, owner],
  );
  return toTask(rows[0]);
}

export async function updateTask(
  id: string,
  owner: string,
  patch: { title?: string; description?: string | null; status?: TaskStatus },
): Promise<Task> {
  const pool = await getPool();
  const { rows } = await pool.query<TaskRow>(
    `UPDATE tasks SET
       title       = COALESCE($3, title),
       description = CASE WHEN $4::boolean THEN $5 ELSE description END,
       status      = COALESCE($6, status),
       updated_at  = now()
     WHERE id = $1 AND owner = $2
     RETURNING *`,
    [id, owner, patch.title ?? null, patch.description !== undefined, patch.description ?? null, patch.status ?? null],
  );
  if (!rows[0]) throw new Error('Task not found or you are not the owner');
  return toTask(rows[0]);
}

export async function deleteTask(id: string, owner: string): Promise<Task> {
  const pool = await getPool();
  const { rows } = await pool.query<TaskRow>('DELETE FROM tasks WHERE id = $1 AND owner = $2 RETURNING *', [id, owner]);
  if (!rows[0]) throw new Error('Task not found or you are not the owner');
  return toTask(rows[0]);
}
