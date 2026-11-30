// authRoutes.js
const express = require('express');
const router = express.Router();
const authController = require('../controllers/authController');
const authMiddleware = require('../middlewares/authMiddleware');
const requireAdmin = require('../middlewares/requireAdmin');

// เส้นทางสำหรับลงทะเบียน (admin เท่านั้นที่เพิ่ม user ได้)
router.post('/register', authMiddleware, requireAdmin, authController.register);

// เส้นทางสำหรับเข้าสู่ระบบ
router.post('/login', authController.login);

// 🔹 เส้นทางสำหรับขอรีเซ็ตรหัสผ่าน
router.post('/request-reset', authController.requestPasswordReset);

// 🔹 เส้นทางสำหรับรีเซ็ตรหัสผ่าน
router.post('/reset-password', authController.resetPassword);

module.exports = router;

