import { useState } from 'react';
import { UserTable } from '@/components/users/UserTable';
import { EditUserModal } from '@/components/users/EditUserModal';
import { useUsers } from '@/hooks/useUsers';
import type { User } from '@/types/user';

export default function UsersPage() {
  const { users, updateUser, deleteUser } = useUsers();
  const [editing, setEditing] = useState<User | null>(null);
  return (
    <div>
      <UserTable users={users} onEdit={setEditing} onDelete={(u) => deleteUser(u.id)} />
      {editing && <EditUserModal user={editing} onSave={(u) => { updateUser(u); setEditing(null); }} onClose={() => setEditing(null)} />}
    </div>
  );
}
