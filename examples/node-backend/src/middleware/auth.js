const jwt = require('jsonwebtoken');
const { jwtSecret } = require('../config');
exports.requireAuth = (req, res, next) => {
  const token = (req.headers.authorization || '').replace('Bearer ', '');
  try { req.user = jwt.verify(token, jwtSecret); next(); } catch { res.status(401).end(); }
};
