import express from "express";
import { sendContactEmail } from "../controller/contactcontroller.js";

const router = express.Router();

router.post("/send-email", sendContactEmail);

export default router;
