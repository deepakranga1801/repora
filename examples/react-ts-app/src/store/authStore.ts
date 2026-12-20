import { create } from 'zustand';
import type { User } from '@/types/user';

interface AuthState { user: User | null; login: (email: string, password: string) => Promise<void>; logout: () => void }

export const useAuthStore = create<AuthState>((set) => ({
  user: null,
  async login(email, password) {
    const res = await fetch('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) });
    set({ user: await res.json() });
  },
  logout: () => set({ user: null }),
}));
