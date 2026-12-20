import { formatCurrency } from '@/utils/format';

export function RevenueChart({ points }: { points: { x: string; y: number }[] }) {
  const max = Math.max(...points.map((p) => p.y), 1);
  return (
    <svg viewBox="0 0 100 40">
      {points.map((p, i) => (
        <rect key={p.x} x={i * 8} y={40 - (p.y / max) * 40} width={6} height={(p.y / max) * 40}>
          <title>{formatCurrency(p.y)}</title>
        </rect>
      ))}
    </svg>
  );
}
