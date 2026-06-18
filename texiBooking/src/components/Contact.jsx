import React, { useState } from "react";
import "../css/Contact.css";
import banner from "../assets/about-banner.jpg";
import { FaMapMarkerAlt, FaPhoneAlt, FaEnvelope } from "react-icons/fa";
import axios from "axios";

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "http://localhost:3003";

const Contact = () => {
  const [form, setForm] = useState({
    firstName: "",
    lastName: "",
    email: "",
    mobile: "",
    message: "",
  });
  const [isSending, setIsSending] = useState(false);
  const [status, setStatus] = useState({ type: "", message: "" });

  const handleChange = (event) => {
    const { name, value } = event.target;
    setForm((prev) => ({ ...prev, [name]: value }));
  };

  const handleSubmit = async (event) => {
    event.preventDefault();

    const payload = {
      firstName: form.firstName.trim(),
      lastName: form.lastName.trim(),
      email: form.email.trim().toLowerCase(),
      mobile: form.mobile.trim(),
      message: form.message.trim(),
    };

    if (!payload.firstName || !payload.lastName || !payload.email || !payload.mobile || !payload.message) {
      setStatus({ type: "error", message: "Please fill all fields before submitting." });
      return;
    }

    try {
      setIsSending(true);
      setStatus({ type: "", message: "" });

      const response = await axios.post(`${API_BASE_URL}/api/v1/contact/send-email`, payload, {
        headers: { "Content-Type": "application/json" },
      });

      setStatus({ type: "success", message: response.data?.message || "Message sent successfully." });
      setForm({ firstName: "", lastName: "", email: "", mobile: "", message: "" });
    } catch (error) {
      setStatus({
        type: "error",
        message: error.response?.data?.message || "Unable to send your message right now.",
      });
    } finally {
      setIsSending(false);
    }
  };

  return (
    <div className="contact-page">

      {/* HERO */}
      <div className="contact-hero">
        <img src={banner} alt="banner" />
        <h1>Contact Us</h1>
      </div>

      {/* INFO CARDS */}
      <div className="contact-cards">

        <div className="contact-card">
          <FaMapMarkerAlt className="contact-icon" />
          <h3>Address :</h3>
          <p>
            Muktimangal Tenament, Near Ducati Show Room,
            Thaltej Cross Road - Gandhinagar Highway,
            Ahmedabad - 380054
          </p>
        </div>

        <div className="contact-card">
          <FaPhoneAlt className="contact-icon" />
          <h3>Mobile Number :</h3>
          <p>+91 8160082339</p>
          <p>+91 8733831435</p>
        </div>

        <div className="contact-card">
          <FaEnvelope className="contact-icon" />
          <h3>Email :</h3>
          <p>Info@samcab.com</p>
        </div>

      </div>

      {/* FORM + MAP */}
      <div className="contact-container">

        {/* FORM */}
        <form className="contact-form" onSubmit={handleSubmit}>

          <h2>Send us an Email</h2>

          <div className="name-row">
            <input type="text" placeholder="First Name" name="firstName" value={form.firstName} onChange={handleChange} />
            <input type="text" placeholder="Last Name" name="lastName" value={form.lastName} onChange={handleChange} />
          </div>

          <input type="email" placeholder="Email" name="email" value={form.email} onChange={handleChange} />
          <input type="text" placeholder="Mobile Number" name="mobile" value={form.mobile} onChange={handleChange} />

          <textarea placeholder="Comment or Message" name="message" value={form.message} onChange={handleChange}></textarea>

          {status.message && <p className={`contact-status ${status.type}`}>{status.message}</p>}

          <button type="submit" disabled={isSending}>{isSending ? "Sending..." : "Submit"}</button>

        </form>

        {/* MAP */}
        <div className="contact-map">

          <iframe
            src="https://maps.google.com/maps?q=ahmedabad&t=&z=13&ie=UTF8&iwloc=&output=embed"
            title="map"
          />

        </div>

      </div>

    </div>
  );
};

export default Contact;