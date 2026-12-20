import express from 'express';
import { tasksRouter } from './routes/tasks';
const app = express();
app.use(express.json());
app.use('/api/tasks', tasksRouter);
app.listen(4000);
