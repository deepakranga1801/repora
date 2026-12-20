const userService = require('../services/userService');

exports.register = async (req, res, next) => {
  try {
    const user = await userService.register(req.body.email, req.body.password);
    res.status(201).json(user);
  } catch (e) { next(e); }
};
exports.login = async (req, res) => {
  const token = await userService.login(req.body.email, req.body.password);
  if (!token) return res.status(401).end();
  res.json({ token });
};
exports.list = async (req, res) => res.json(await userService.list());
exports.get = async (req, res) => res.json(await userService.get(req.params.id));
exports.remove = async (req, res) => { await userService.remove(req.params.id); res.status(204).end(); };
