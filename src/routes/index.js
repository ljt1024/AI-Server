const { Router } = require('express');
const modelRoutes = require('./modelRoutes');
const fileRoutes = require('./fileRoutes');
const chatRoutes = require('./chatRoutes');
const shareRoutes = require('./shareRoutes');

const router = Router();

router.use(modelRoutes);
router.use(fileRoutes);
router.use(chatRoutes);
router.use(shareRoutes);

module.exports = router;
