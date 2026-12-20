import { Router } from 'express';
import { TaskService } from '../services/TaskService';

export const tasksRouter = Router();
const service = new TaskService();

tasksRouter.get('/', async (_req, res) => {
  res.json(await service.list());
});
tasksRouter.post('/:id/complete', async (req, res) => {
  res.json(await service.complete(req.params.id));
});
