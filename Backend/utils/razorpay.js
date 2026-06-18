import Razorpay from "razorpay";
import crypto from "crypto";

export const getRazorpayClient = () => {
  const key_id = process.env.RAZORPAY_KEY_ID;
  const key_secret = process.env.RAZORPAY_KEY_SECRET;
  if (!key_id || !key_secret) {
    throw new Error("Razorpay keys are not configured");
  }
  return new Razorpay({ key_id, key_secret });
};

export const verifyRazorpaySignature = (payloadBuffer, signature) => {
  const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
  if (!webhookSecret) {
    throw new Error("Razorpay webhook secret is not configured");
  }
  const expected = crypto.createHmac("sha256", webhookSecret).update(payloadBuffer).digest("hex");
  return expected === signature;
};
