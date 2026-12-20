import { TaskRepository } from '../repositories/TaskRepository';
import { isOverdue } from '@acme/shared';

export class TaskService {
  private repo = new TaskRepository();
  async list() {
    const tasks = await this.repo.all();
    return tasks.map((t) => ({ ...t, overdue: isOverdue(t.due) }));
  }
  async complete(id: string) {
    return this.repo.markDone(id);
  }
}
