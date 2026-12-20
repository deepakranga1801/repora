const { Router } = require('express');
const userController = require('../controllers/userController');
const { requireAuth } = require('../middleware/auth');

const router = Router();
router.post('/register', userController.register);
router.post('/login', userController.login);
router.get('/', requireAuth, userController.list);
router.get('/:id', requireAuth, userController.get);
router.delete('/:id', requireAuth, userController.remove);
module.exports = router;
