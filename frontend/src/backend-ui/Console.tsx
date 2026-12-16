import { useEffect, useState } from 'react';
import { gql } from '../api';

const FIELDS = 'id title description status owner createdAt updatedAt';

const EXAMPLES: { label: string; query: string }[] = [
  { label: 'List all tasks', query: `query {\n  listTasks {\n    id\n    title\n    status\n    owner\n    createdAt\n  }\n}` },
  { label: 'Only TODO', query: `query {\n  listTasks(status: TODO) {\n    title\n    status\n  }\n}` },
  { label: 'Stats (Fargate)', query: `query {\n  taskStats {\n    total\n    todo\n    inProgress\n    done\n    avgAgeHours\n  }\n}` },
  { label: 'Create task', query: `mutation {\n  createTask(input: { title: "Added from backend" }) {\n    ${FIELDS.split(' ').join('\n    ')}\n  }\n}` },
  { label: 'Update status', query: `mutation {\n  updateTask(input: { id: "PASTE_ID_HERE", status: DONE }) {\n    ${FIELDS.split(' ').join('\n    ')}\n  }\n}` },
  { label: 'Delete task', query: `mutation {\n  deleteTask(id: "PASTE_ID_HERE") {\n    ${FIELDS.split(' ').join('\n    ')}\n  }\n}` },
];

const EVENTS = ['onCreateTask', 'onUpdateTask', 'onDeleteTask'];

export default function Console(props: { endpoint: string; username: string; signOut: () => void }) {
  const [query, setQuery] = useState(EXAMPLES[0].query);
  const [result, setResult] = useState('Press Run to see the response.');
  const [running, setRunning] = useState(false);
  const [events, setEvents] = useState<string[]>([]);

  useEffect(() => {
    const log = (line: string) =>
      setEvents((old) => [`${new Date().toLocaleTimeString()}  ${line}`, ...old].slice(0, 100));
    const subs = EVENTS.map((name) =>
      (
        gql().graphql({ query: `subscription { ${name} { ${FIELDS} } }` }) as {
          subscribe: (o: object) => { unsubscribe(): void };
        }
      ).subscribe({
        next: (msg: { data: Record<string, { title?: string; status?: string; owner?: string } | null> }) => {
          const t = msg.data?.[name];
          log(`${name}  ${t?.title ?? ''}  ${t?.status ?? ''}  ${t?.owner ?? ''}`);
        },
        error: (e: unknown) => log(`${name} error: ${JSON.stringify(e)}`),
      }),
    );
    return () => subs.forEach((s) => s.unsubscribe());
  }, []);

  async function run() {
    setRunning(true);
    try {
      setResult(JSON.stringify(await gql().graphql({ query }), null, 2));
    } catch (e) {
      // Amplify throws { data, errors } for GraphQL errors
      const err = e as { errors?: unknown; message?: string };
      setResult(JSON.stringify(err.errors ? e : { error: err.message ?? String(e) }, null, 2));
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="console">
      <header>
        <div>
          <h1>GraphQL Backend</h1>
          <code>{props.endpoint}</code>
        </div>
        <span>
          {props.username} <button onClick={props.signOut}>Sign out</button>
        </span>
      </header>
      <nav>
        {EXAMPLES.map((e) => (
          <button key={e.label} className="example" onClick={() => setQuery(e.query)}>
            {e.label}
          </button>
        ))}
      </nav>
      <div className="panes">
        <section>
          <h2>Query</h2>
          <textarea value={query} onChange={(e) => setQuery(e.target.value)} spellCheck={false} />
          <button onClick={run} disabled={running || query.trimStart().startsWith('subscription')}>
            {running ? 'Running…' : '▶ Run'}
          </button>
        </section>
        <section>
          <h2>Response</h2>
          <pre>{result}</pre>
        </section>
      </div>
      <section>
        <h2>Live events (subscriptions)</h2>
        <pre className="events">
          {events.length ? events.join('\n') : 'Waiting. Add or change a task in the frontend and it will appear here.'}
        </pre>
      </section>
    </div>
  );
}
