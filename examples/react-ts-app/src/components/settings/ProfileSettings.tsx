import { useAuthStore } from '@/store/authStore';
import { userService } from '@/services/userService';

export function ProfileSettings() {
  const user = useAuthStore((s) => s.user);
  return <button onClick={() => user && userService.update(user.id, { name: user.name })}>Save profile</button>;
}
