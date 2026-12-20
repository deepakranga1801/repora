import type { Task } from '@acme/shared';
export async function fetchTasks(): Promise<Task[]> {
  const r = await fetch('/api/tasks');
  return r.json();
}
export async function completeTask(id: string) {
  await fetch(`/api/tasks/${id}/complete`, { method: 'POST' });
}
