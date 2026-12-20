const bus = require('./bus');
const { sendWelcomeEmail } = require('../integrations/mailer');
bus.on('user.registered', (user) => sendWelcomeEmail(user.email));
