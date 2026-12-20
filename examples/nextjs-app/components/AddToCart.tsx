'use client';
import { useRouter } from 'next/navigation';
export function AddToCart({ productId }: { productId: string }) {
  const router = useRouter();
  return <button onClick={() => { localStorage.setItem('cart', productId); router.push('/checkout'); }}>Add to cart</button>;
}
