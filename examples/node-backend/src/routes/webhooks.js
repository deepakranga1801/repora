const express = require('express');
const { handleStripeEvent } = require('../integrations/stripeClient');
const router = express.Router();
router.post('/stripe', (req, res) => {
  handleStripeEvent(req.body);
  res.sendStatus(200);
});
module.exports = router;
