import { getProduct } from '@/lib/products';
import { AddToCart } from '@/components/AddToCart';

export default async function ProductPage({ params }: { params: { id: string } }) {
  const product = await getProduct(params.id);
  if (!product) return <p>Not found</p>;
  return <article><h1>{product.name}</h1><AddToCart productId={product.id} /></article>;
}
