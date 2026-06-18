import express from "express";
import { addFavoriteDriver, addPaymentMethod, addSupportTicketMessage, appleOAuthLogin, applyPromo, cancelRide, configureSplitFare, createPaymentOrder, createRide, createRideShareLink, createSupportTicket, createWalletTopupOrder, deelete, deletePaymentMethod, deleteSavedPlace, deleteTrustedContact, downloadRideInvoice, emailRideInvoice, forgotPassword, getCancelPreview, getTrustedContacts, getWallet, getWalletTransactions, getall, getmobile, getMyRides, getPaymentMethods, getProfile, getRideDetail, getSavedPlaces, getone, googleOAuthLogin, listFavoriteDrivers, listSupportTickets, login, logout, me, payRide, paySplitShare, rateRide, refundRide, register, removeFavoriteDriver, reportRideIssue, resetPassword, streamRideEvents, triggerSos, updateLanguage, updateProfile, updateRideStatus, updateuser, updatenewway, upsertSavedPlace, upsertTrustedContact, verifyRidePin, sendRideChatMessage, getMaskedCallNumber } from "../controller/registercontroller.js";
import { createSamCabSession, deleteSamCabSession, getSamCabSession, listSamCabSessions, pinSamCabSession, renameSamCabSession, sendSamCabMessage } from "../controller/chatbotcontroller.js";
import auth from "../middleware/auth.js";
import { authMiddleware } from "../utils/authMiddleware.js";
import { createRateLimit } from "../middleware/rateLimit.js";


const router = express.Router();
const authRateLimit = createRateLimit({ windowMs: 15 * 60 * 1000, max: 12, message: "Too many auth attempts. Try again later." });

router.post("/register",register)
router.post("/login", authRateLimit, login)
router.post("/oauth/google", googleOAuthLogin)
router.post("/oauth/apple", appleOAuthLogin)
router.post("/forgot-password", authRateLimit, forgotPassword)
router.post("/reset-password", authRateLimit, resetPassword)

router.use(auth)

router.post("/logout", logout)
router.get("/me", me)
router.get("/profile", getProfile)
router.patch("/profile", updateProfile)
router.post("/language", updateLanguage)
router.get("/saved-places", getSavedPlaces)
router.post("/saved-places", upsertSavedPlace)
router.delete("/saved-places/:placeId", deleteSavedPlace)
router.get("/favorites", listFavoriteDrivers)
router.post("/favorites", addFavoriteDriver)
router.delete("/favorites/:driverId", removeFavoriteDriver)
router.get("/trusted-contacts", getTrustedContacts)
router.post("/trusted-contacts", upsertTrustedContact)
router.delete("/trusted-contacts/:contactId", deleteTrustedContact)
router.get("/rides", getMyRides)
router.get("/ride-events/stream", streamRideEvents)
router.get("/rides/:bookingId", getRideDetail)
router.post("/rides", createRide)
router.get("/rides/:bookingId/cancel-preview", getCancelPreview)
router.post("/rides/:bookingId/cancel", cancelRide)
router.post("/rides/:bookingId/status", updateRideStatus)
router.post("/rides/:bookingId/pin/verify", verifyRidePin)
router.post("/rides/:bookingId/sos", triggerSos)
router.post("/rides/:bookingId/pay", payRide)
router.post("/rides/:bookingId/promo", applyPromo)
router.post("/rides/:bookingId/split", configureSplitFare)
router.post("/rides/:bookingId/split/pay", paySplitShare)
router.post("/rides/:bookingId/refund", refundRide)
router.post("/rides/:bookingId/share-link", createRideShareLink)
router.post("/rides/:bookingId/email-invoice", emailRideInvoice)
router.get("/rides/:bookingId/receipt", downloadRideInvoice)
router.post("/rides/:bookingId/rate", rateRide)
router.post("/rides/:bookingId/report-issue", reportRideIssue)
router.post("/rides/:bookingId/chat", sendRideChatMessage)
router.get("/rides/:bookingId/masked-call", getMaskedCallNumber)
router.post("/chatbot/sessions", createSamCabSession)
router.get("/chatbot/sessions", listSamCabSessions)
router.get("/chatbot/sessions/:sessionId", getSamCabSession)
router.patch("/chatbot/sessions/:sessionId", renameSamCabSession)
router.patch("/chatbot/sessions/:sessionId/pin", pinSamCabSession)
router.delete("/chatbot/sessions/:sessionId", deleteSamCabSession)
router.post("/chatbot/message", sendSamCabMessage)
router.post("/support/tickets", createSupportTicket)
router.get("/support/tickets", listSupportTickets)
router.post("/support/tickets/:ticketId/messages", addSupportTicketMessage)
router.get("/payments", getPaymentMethods)
router.post("/payments", addPaymentMethod)
router.post("/payments/create", createPaymentOrder)
router.delete("/payments/:methodId", deletePaymentMethod)
router.get("/wallet", getWallet)
router.get("/wallet/transactions", getWalletTransactions)
router.post("/wallet/topup", createWalletTopupOrder)
router.get("/getall", authMiddleware, getall)
router.get("/getone/:id", authMiddleware, getone)
router.get("/getmobile", authMiddleware, getmobile)
router.delete("/deelete/:id", authMiddleware, deelete)
router.put("/update/:id", auth, updateuser)
router.put("/updatepass/:id", auth, updatenewway)


export default router   
