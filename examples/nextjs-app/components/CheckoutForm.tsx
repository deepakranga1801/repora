'use client';
import { useRouter } from 'next/navigation';
export function CheckoutForm() {
  const router = useRouter();
  async function submit() {
    const productIds = [localStorage.getItem('cart')];
    const res = await fetch('/api/orders', { method: 'POST', body: JSON.stringify({ productIds }) });
    if (res.ok) router.push('/orders');
  }
  return <button onClick={submit}>Pay</button>;
}
