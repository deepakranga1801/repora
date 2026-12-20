import { useEffect, useState } from 'react';
import { api } from '@/services/api';

export function useStats() {
  const [stats, setStats] = useState({ users: 0, revenue: 0, series: [] as { x: string; y: number }[] });
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    api.get('/api/stats').then((r) => { setStats(r.data); setLoading(false); });
  }, []);
  return { stats, loading };
}
