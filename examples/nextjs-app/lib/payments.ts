import Stripe from 'stripe';
const stripe = new Stripe(process.env.STRIPE_KEY ?? '');

export async function createPaymentIntent(orderId: string) {
  return stripe.paymentIntents.create({ amount: 1000, currency: 'usd', metadata: { orderId } });
}
