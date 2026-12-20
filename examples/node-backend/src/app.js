const express = require('express');
const cors = require('cors');
const usersRouter = require('./routes/users');
const projectsRouter = require('./routes/projects');
const webhooksRouter = require('./routes/webhooks');
const { errorHandler } = require('./middleware/errors');

const app = express();
app.use(cors({ origin: '*' }));
app.use(express.json());
app.use('/api/users', usersRouter);
app.use('/api/projects', projectsRouter);
app.use('/webhooks', webhooksRouter);
app.use(errorHandler);

module.exports = app;
