const express = require('express');
const projectController = require('../controllers/projectController');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();
router.get('/', requireAuth, projectController.list);
router.post('/', requireAuth, projectController.create);
module.exports = router;
