import { userService } from '@/services/userService';

export function SecuritySettings() {
  return <button onClick={() => userService.changePassword('old', 'new')}>Change password</button>;
}
