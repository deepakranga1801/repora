import { NextResponse } from 'next/server';
import { createOrder } from '@/lib/orders';
import { requireUser } from '@/lib/auth';

export async function POST(req: Request) {
  const user = await requireUser();
  const body = await req.json();
  if (!Array.isArray(body.productIds) || body.productIds.length === 0) return NextResponse.json({ error: 'empty' }, { status: 400 });
  return NextResponse.json(await createOrder(user.id, body.productIds));
}
