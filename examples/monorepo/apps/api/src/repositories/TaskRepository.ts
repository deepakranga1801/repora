import { Pool } from 'pg';
import type { Task } from '@acme/shared';
const pool = new Pool();
export class TaskRepository {
  async all(): Promise<Task[]> {
    const r = await pool.query('select * from tasks');
    return r.rows;
  }
  async markDone(id: string) {
    await pool.query('update tasks set done = true where id = $1', [id]);
    return { id, done: true };
  }
}
