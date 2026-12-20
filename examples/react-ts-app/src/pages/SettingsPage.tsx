import { ProfileSettings } from '@/components/settings/ProfileSettings';
import { SecuritySettings } from '@/components/settings/SecuritySettings';

export default function SettingsPage() {
  return (
    <div>
      <ProfileSettings />
      <SecuritySettings />
    </div>
  );
}
