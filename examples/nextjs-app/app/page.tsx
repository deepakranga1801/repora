import { ProductGrid } from '@/components/ProductGrid';
import { listProducts } from '@/lib/products';

export default async function HomePage() {
  const products = await listProducts();
  return <main><h1>Shop</h1><ProductGrid products={products} /></main>;
}
