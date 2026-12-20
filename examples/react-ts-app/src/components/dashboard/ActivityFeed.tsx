import { useEffect, useState } from 'react';
import { api } from '@/services/api';

export function ActivityFeed() {
  const [items, setItems] = useState<{ id: string; text: string }[]>([]);
  useEffect(() => {
    api.get('/api/activity').then((r) => setItems(r.data));
  }, []);
  return <ul>{items.map((i) => <li key={i.id}>{i.text}</li>)}</ul>;
}
