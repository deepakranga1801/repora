const Project = require('../models/Project');
const { slugify } = require('../utils/strings');
exports.listFor = (ownerId) => Project.find({ owner: ownerId });
exports.create = (ownerId, data) => Project.create({ ...data, slug: slugify(data.name), owner: ownerId });
