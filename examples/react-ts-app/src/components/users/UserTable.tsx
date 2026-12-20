import type { User } from '@/types/user';
import { formatDate } from '@/utils/format';

interface Props { users: User[]; onEdit: (u: User) => void; onDelete: (u: User) => void }

export function UserTable({ users, onEdit, onDelete }: Props) {
  return (
    <table>
      <tbody>
        {users.map((u) => (
          <tr key={u.id}>
            <td>{u.name}</td>
            <td>{u.role === 'admin' ? 'Administrator' : u.role === 'editor' ? 'Editor' : 'Viewer'}</td>
            <td>{formatDate(u.createdAt)}</td>
            <td><button onClick={() => onEdit(u)}>Edit</button><button onClick={() => onDelete(u)}>Delete</button></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
