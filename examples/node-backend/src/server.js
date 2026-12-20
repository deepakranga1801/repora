const app = require('./app');
const { connect } = require('./db');
require('./jobs/cleanup');
require('./events/listeners');

connect().then(() => app.listen(process.env.PORT || 4000));
