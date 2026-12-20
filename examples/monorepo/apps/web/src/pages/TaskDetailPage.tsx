import { useParams } from 'react-router-dom';
import { completeTask } from '../api/tasks';
export function TaskDetailPage() {
  const { id } = useParams();
  return <button onClick={() => completeTask(id!)}>Complete</button>;
}
