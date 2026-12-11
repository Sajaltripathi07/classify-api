import { Router } from "express";
import { classifyController } from "../controllers/classify.controller";

const router = Router();

router.post("/classify", classifyController);

export default router;
