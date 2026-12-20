import { formatNumber } from '@/utils/format';

export function StatCard({ label, value }: { label: string; value: number }) {
  return <div className="card"><span>{label}</span><strong>{formatNumber(value)}</strong></div>;
}
