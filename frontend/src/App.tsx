import { useCallback, useEffect, useState } from 'react';
import { gql, mutations, queries, run, subscriptions, type Task, type TaskStats, type TaskStatus } from './api';

const NEXT: Record<TaskStatus, TaskStatus> = { TODO: 'IN_PROGRESS', IN_PROGRESS: 'DONE', DONE: 'TODO' };
const LABEL: Record<TaskStatus, string> = { TODO: 'To do', IN_PROGRESS: 'In progress', DONE: 'Done' };

export default function App({ username, signOut }: { username: string; signOut: () => void }) {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [stats, setStats] = useState<TaskStats | null>(null);
  const [title, setTitle] = useState('');
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [l, s] = await Promise.all([
        run<{ listTasks: Task[] }>(queries.list),
        run<{ taskStats: TaskStats }>(queries.stats),
      ]);
      setTasks(l.listTasks);
      setStats(s.taskStats);
      setError(null);
    } catch (e) {
      setError(describe(e));
    }
  }, []);

  useEffect(() => {
    void refresh();
    // Live updates: any create/update/delete (from any user) triggers a refetch.
    const subs = subscriptions.map((query) =>
      (gql().graphql({ query }) as { subscribe: (o: object) => { unsubscribe(): void } }).subscribe({
        next: () => void refresh(),
        error: (e: unknown) => setError(describe(e)),
      }),
    );
    return () => subs.forEach((s) => s.unsubscribe());
  }, [refresh]);

  const guarded = (fn: () => Promise<unknown>) => async () => {
    try {
      await fn();
    } catch (e) {
      setError(describe(e));
    }
  };

  return (
    <main>
      <header>
        <h1>Team Tasks</h1>
        <span>
          {username} <button onClick={signOut}>Sign out</button>
        </span>
      </header>

      {error && <p className="error">{error}</p>}

      {stats && (
        <section className="stats" aria-label="Task statistics (served by the private Fargate GraphQL server)">
          <div><b>{stats.total}</b> total</div>
          <div><b>{stats.todo}</b> to do</div>
          <div><b>{stats.inProgress}</b> in progress</div>
          <div><b>{stats.done}</b> done</div>
          <div><b>{stats.avgAgeHours.toFixed(1)}h</b> avg age</div>
        </section>
      )}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!title.trim()) return;
          void guarded(async () => {
            await run(mutations.create, { input: { title } });
            setTitle('');
          })();
        }}
      >
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="New task…" maxLength={200} />
        <button type="submit">Add</button>
      </form>

      <ul>
        {tasks.map((t) => (
          <li key={t.id} className={t.status.toLowerCase()}>
            <span className="title">{t.title}</span>
            <small>{t.owner}</small>
            <button
              disabled={t.owner !== username}
              onClick={guarded(() => run(mutations.update, { input: { id: t.id, status: NEXT[t.status] } }))}
            >
              {LABEL[t.status]}
            </button>
            <button disabled={t.owner !== username} onClick={guarded(() => run(mutations.remove, { id: t.id }))}>
              ✕
            </button>
          </li>
        ))}
        {tasks.length === 0 && <li className="empty">No tasks yet.</li>}
      </ul>
    </main>
  );
}

function describe(e: unknown): string {
  const errs = (e as { errors?: { message: string }[] }).errors;
  return errs?.[0]?.message ?? (e as Error).message ?? 'Unexpected error';
}
