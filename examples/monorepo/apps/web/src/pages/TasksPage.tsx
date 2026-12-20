import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { Task } from '@acme/shared';
import { TaskList } from '../components/TaskList';
import { fetchTasks } from '../api/tasks';

export function TasksPage() {
  const [tasks, setTasks] = useState<Task[]>([]);
  useEffect(() => { fetchTasks().then(setTasks); }, []);
  return <div><TaskList tasks={tasks} /><Link to="/tasks/new">New</Link></div>;
}
