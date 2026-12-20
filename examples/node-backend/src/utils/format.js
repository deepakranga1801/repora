const { slugify } = require('./strings');
exports.formatEmail = (to, subject) => JSON.stringify({ to, subject, tag: slugify(subject) });
