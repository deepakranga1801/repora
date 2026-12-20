const projectService = require('../services/projectService');
exports.list = async (req, res) => res.json(await projectService.listFor(req.user.id));
exports.create = async (req, res) => res.status(201).json(await projectService.create(req.user.id, req.body));
