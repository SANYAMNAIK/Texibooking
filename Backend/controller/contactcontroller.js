import { createEmailTransport, isEmailTransportConfigured } from "../utils/emailTransport.js";

export const sendContactEmail = async (req, res) => {
  try {
    const { firstName, lastName, email, mobile, message } = req.body;

    if (!firstName || !lastName || !email || !mobile || !message) {
      return res.status(400).json({
        message: "All fields are required",
      });
    }

    const toEmail = process.env.CONTACT_RECEIVER_EMAIL || process.env.SMTP_USER;
    const senderName = `${firstName} ${lastName}`.trim();

    if (!isEmailTransportConfigured() || !toEmail) {
      return res.status(503).json({
        message: "Email service is not configured yet. Please set SMTP variables in backend .env",
      });
    }

    const transporter = createEmailTransport();
    if (!transporter) {
      return res.status(503).json({
        message: "Email service is not configured yet. Please set SMTP variables in backend .env",
      });
    }

    await transporter.sendMail({
      from: `SamCab Contact Form <${process.env.SMTP_USER}>`,
      to: toEmail,
      replyTo: email.trim().toLowerCase(),
      subject: `New Contact Request from ${senderName}`,
      text: [
        `Name: ${senderName}`,
        `Email: ${email}`,
        `Mobile: ${mobile}`,
        "",
        "Message:",
        message,
      ].join("\n"),
      html: `
        <h2>New Contact Form Submission</h2>
        <p><strong>Name:</strong> ${senderName}</p>
        <p><strong>Email:</strong> ${email}</p>
        <p><strong>Mobile:</strong> ${mobile}</p>
        <p><strong>Message:</strong></p>
        <p>${String(message).replace(/\n/g, "<br />")}</p>
      `,
    });

    return res.status(200).json({
      message: "Your message has been sent successfully.",
    });
  } catch (error) {
    console.error("Contact email error:", error);

    return res.status(500).json({
      message: "Unable to send email right now. Please try again later.",
    });
  }
};
