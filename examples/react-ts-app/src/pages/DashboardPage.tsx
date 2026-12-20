import { StatCard } from '@/components/dashboard/StatCard';
import { RevenueChart } from '@/components/dashboard/RevenueChart';
import { ActivityFeed } from '@/components/dashboard/ActivityFeed';
import { useStats } from '@/hooks/useStats';
import { Link } from 'react-router-dom';

/** Overview section with KPIs, revenue and recent activity. */
export default function DashboardPage() {
  const { stats, loading } = useStats();
  if (loading) return <p>Loading…</p>;
  return (
    <section>
      <h1>Overview</h1>
      <StatCard label="Users" value={stats.users} />
      <StatCard label="Revenue" value={stats.revenue} />
      <RevenueChart points={stats.series} />
      <ActivityFeed />
      <Link to="/users">Manage users</Link>
    </section>
  );
}
