const express = require("express");

const {
  createWorker,
  getWorkers,
  updateWorker,
  deleteWorker,
} = require("../controllers/workerController");

const { protect, superAdminOnly } = require("../middleware/authMiddleware");
const { requireStarlitWebsiteAccess } = require("../middleware/clientAccessMiddleware");
const router = express.Router();
router.use(protect, requireStarlitWebsiteAccess);

router.get("/", getWorkers);

router.post("/", superAdminOnly, createWorker);

router.patch("/:id", superAdminOnly, updateWorker);

router.delete("/:id", superAdminOnly, deleteWorker);

module.exports = router;
