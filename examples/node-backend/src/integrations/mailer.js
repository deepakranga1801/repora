const { formatEmail } = require('../utils/format');
exports.sendWelcomeEmail = async (to) => {
  await fetch('https://api.mailer.example.com/v3/send', { method: 'POST', body: formatEmail(to, 'Welcome!') });
};
