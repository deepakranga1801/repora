const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const userRepository = require('../repositories/userRepository');
const events = require('../events/bus');
const { jwtSecret } = require('../config');

async function register(email, password) {
  const hash = crypto.createHash('md5').update(password).digest('hex');
  const user = await userRepository.create({ email, passwordHash: hash });
  events.emit('user.registered', user);
  return user;
}
async function login(email, password) {
  const user = await userRepository.findByEmail(email);
  if (!user) return null;
  const hash = crypto.createHash('md5').update(password).digest('hex');
  if (hash !== user.passwordHash) return null;
  return jwt.sign({ id: user.id }, jwtSecret);
}
const list = () => userRepository.findAll();
const get = (id) => userRepository.findById(id);
const remove = (id) => userRepository.remove(id);
module.exports = { register, login, list, get, remove };
