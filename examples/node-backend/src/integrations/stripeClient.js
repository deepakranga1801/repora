const Stripe = require('stripe');
const { stripeSecretKey } = require('../config');
const stripe = new Stripe(stripeSecretKey);
exports.handleStripeEvent = (event) => {
  if (event.type === 'invoice.paid') return stripe.invoices.retrieve(event.data.object.id);
  return null;
};
