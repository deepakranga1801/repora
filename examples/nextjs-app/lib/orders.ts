import { prisma } from './db';
import { createPaymentIntent } from './payments';

export async function createOrder(userId: string, productIds: string[]) {
  const order = await prisma.order.create({ data: { userId, status: 'pending', items: { create: productIds.map((productId) => ({ productId })) } } });
  await createPaymentIntent(order.id);
  return order;
}
