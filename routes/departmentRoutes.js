const express = require("express");
const router = express.Router();
const controller = require("../controllers/departmentController");
const authMiddleware = require("../middlewares/authMiddleware");
const requireAdmin = require("../middlewares/requireAdmin");

// ทุก route ของแผนกต้อง login และเป็น admin เท่านั้น
router.use(authMiddleware, requireAdmin);

router.get("/", controller.getAllDepartments); // 🔍 GET ทั้งหมด
router.post("/", controller.createDepartment); // ➕ สร้างใหม่
router.patch("/:id", controller.updateDepartment); // ✏️ แก้ไข

module.exports = router;
