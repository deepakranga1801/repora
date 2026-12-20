import Link from 'next/link';
import { ProductCard } from './ProductCard';
export function ProductGrid({ products }: { products: { id: string; name: string; price: number }[] }) {
  return <div>{products.map((p) => <Link key={p.id} href={`/products/${p.id}`}><ProductCard product={p} /></Link>)}</div>;
}
