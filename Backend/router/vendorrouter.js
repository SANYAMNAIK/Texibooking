import express from "express";
import multer from "multer";
import {
	addVehicle,
	adminListPendingKyc,
	adminReviewKycDocument,
	adminViewKycDocument,
	appleOAuthVendorLogin,
	forgotPassword,
	getActiveRide,
	getEarningsSummary,
	getMyKycDocuments,
	getMyKycStatus,
	getVendorSettings,
	getMyVehicles,
	getMaskedCallNumberVendor,
	getPendingRideRequests,
	googleOAuthVendorLogin,
	listVendorRides,
	login,
	logout,
	me,
	register,
	resetPassword,
	requestPayout,
	sendRideChatMessageVendor,
	setVendorAvailability,
	deleteVehicle,
	updateRideStatusVendor,
	updateVendorSettings,
	updateVehicle,
	updateVendor,
	uploadKycDocument,
	downloadMyKycDocument,
	updateLocation,
	acceptRideRequest,
	rejectRideRequest,
} from "../controller/vendorcontroller.js";
import auth from "../middleware/auth.js";

const router = express.Router();
const upload = multer({
	storage: multer.memoryStorage(),
	limits: { fileSize: 8 * 1024 * 1024 },
});

router.post("/register",register)
router.post("/login",login)
router.post("/oauth/google", googleOAuthVendorLogin)
router.post("/oauth/apple", appleOAuthVendorLogin)
router.post("/forgot-password", forgotPassword)
router.post("/reset-password", resetPassword)
router.get("/me", auth, me)
router.get("/settings", auth, getVendorSettings)
router.patch("/settings", auth, updateVendorSettings)
router.put("/update/:id", auth, updateVendor)
router.post("/kyc/documents", auth, upload.single("file"), uploadKycDocument)
router.get("/kyc/documents", auth, getMyKycDocuments)
router.get("/kyc/documents/:docType/download", auth, downloadMyKycDocument)
router.get("/kyc/status", auth, getMyKycStatus)
router.get("/admin/kyc/pending", auth, adminListPendingKyc)
router.patch("/admin/kyc/:documentId/review", auth, adminReviewKycDocument)
router.get("/admin/kyc/:documentId/view", auth, adminViewKycDocument)
router.post("/vehicles", auth, addVehicle)
router.get("/vehicles", auth, getMyVehicles)
router.patch("/vehicles/:vehicleId", auth, updateVehicle)
router.delete("/vehicles/:vehicleId", auth, deleteVehicle)
router.patch("/availability", auth, setVendorAvailability)
router.patch("/location", auth, updateLocation)
router.get("/rides/requests/pending", auth, getPendingRideRequests)
router.post("/rides/:bookingId/accept", auth, acceptRideRequest)
router.post("/rides/:bookingId/reject", auth, rejectRideRequest)
router.post("/rides/:bookingId/status", auth, updateRideStatusVendor)
router.post("/rides/:bookingId/chat", auth, sendRideChatMessageVendor)
router.get("/rides/:bookingId/masked-call", auth, getMaskedCallNumberVendor)
router.get("/rides/active", auth, getActiveRide)
router.get("/rides/history", auth, listVendorRides)
router.get("/earnings/summary", auth, getEarningsSummary)
router.post("/payouts/request", auth, requestPayout)
router.post("/logout", auth, logout)

export default router