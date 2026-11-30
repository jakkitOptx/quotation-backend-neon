// middlewares/requireAdmin.js
// ใช้ต่อจาก authMiddleware เสมอ (ต้องมี req.user แล้ว)
const requireAdmin = (req, res, next) => {
  if (!req.user) {
    return res.status(401).json({ message: "Unauthorized" });
  }

  if (req.user.role !== "admin") {
    return res.status(403).json({ message: "Permission denied. Admin only." });
  }

  next();
};

module.exports = requireAdmin;
