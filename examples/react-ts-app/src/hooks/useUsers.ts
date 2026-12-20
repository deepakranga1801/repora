import { useEffect, useState } from 'react';
import { userService } from '@/services/userService';
import type { User } from '@/types/user';

export function useUsers() {
  const [users, setUsers] = useState<User[]>([]);
  useEffect(() => { userService.list().then(setUsers); }, []);
  async function updateUser(u: User) {
    const saved = await userService.update(u.id, u);
    setUsers((all) => all.map((x) => (x.id === saved.id ? saved : x)));
  }
  async function deleteUser(id: string) {
    await userService.remove(id);
    setUsers((all) => all.filter((x) => x.id !== id));
  }
  return { users, updateUser, deleteUser };
}
