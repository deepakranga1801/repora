const { formatEmail } = require('./format');
exports.slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-');
exports.emailLabel = (e) => formatEmail(e, '');
