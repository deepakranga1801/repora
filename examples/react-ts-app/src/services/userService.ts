import { api } from './api';
import type { User } from '@/types/user';

export const userService = {
  async list(): Promise<User[]> {
    const r = await api.get('/api/users');
    return r.data;
  },
  async update(id: string, patch: Partial<User>): Promise<User> {
    const r = await api.put(`/api/users/${id}`, patch);
    return r.data;
  },
  async remove(id: string) {
    await api.delete(`/api/users/${id}`);
  },
  async changePassword(oldPassword: string, newPassword: string) {
    await fetch('/api/auth/password', { method: 'POST', body: JSON.stringify({ oldPassword, newPassword }) });
  },
};
