const cron = require('node-cron');
const userRepository = require('../repositories/userRepository');
cron.schedule('0 * * * *', async () => {
  const users = await userRepository.findAll();
  return users.length;
});
