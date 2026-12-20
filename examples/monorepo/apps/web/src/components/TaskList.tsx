import type { Task } from '@acme/shared';
import { formatDue } from '@acme/shared';
export function TaskList({ tasks }: { tasks: Task[] }) {
  return <ul>{tasks.map((t) => <li key={t.id}>{t.title} - {formatDue(t.due)}</li>)}</ul>;
}
