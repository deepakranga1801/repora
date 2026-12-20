import { useState } from 'react';
import type { User } from '@/types/user';
import { validateEmail } from '@/utils/validation';

export function EditUserModal({ user, onSave, onClose }: { user: User; onSave: (u: User) => void; onClose: () => void }) {
  const [draft, setDraft] = useState(user);
  const [error, setError] = useState<string | null>(null);
  function save() {
    if (!validateEmail(draft.email)) { setError('Invalid email'); return; }
    onSave(draft);
  }
  return (
    <dialog open>
      <input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
      <input value={draft.email} onChange={(e) => setDraft({ ...draft, email: e.target.value })} />
      {error && <p>{error}</p>}
      <button onClick={save}>Save</button><button onClick={onClose}>Cancel</button>
    </dialog>
  );
}
