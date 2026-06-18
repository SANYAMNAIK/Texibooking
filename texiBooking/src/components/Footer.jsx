import React from "react"
import "../css/Footer.css"
import logo from "../assets/logo.png"
import { FaFacebookF, FaInstagram, FaTwitter } from "react-icons/fa"
import { FaEnvelope, FaPhone, FaMapMarkerAlt } from "react-icons/fa"

const Footer = () => {
  return (
    <footer className="footer">

      {/* LOGO */}
      <div className="footer-logo">
        <img src={logo} alt="logo" />
      </div>

      <div className="footer-container">

        {/* USEFUL LINKS */}
        <div className="footer-section">
          <h3>Useful Links</h3>
          <p>Home</p>
          <p>About</p>
          <p>Contact</p>
        </div>

        {/* CONTACT */}
        <div className="footer-section">
          <h3>Contact Us</h3>

          <div className="footer-item">
            <FaEnvelope className="icon"/>
            <span>Info@samcab.com</span>
          </div>

          <div className="footer-item">
            <FaPhone className="icon"/>
            <span>+91 8160082339</span>
          </div>

          <div className="footer-item">
            <FaPhone className="icon"/>
            <span>+91 8733831435</span>
          </div>

          <div className="social-icons">
            <FaFacebookF />
            <FaInstagram />
            <FaTwitter />
          </div>

        </div>

        {/* ADDRESS */}
        <div className="footer-section">
          <h3>Address</h3>

          <div className="footer-item">
            <FaMapMarkerAlt className="icon"/>
            <span>
              Muktimangal Tenament, Near Ducati Show Room,
              Thaltej Cross Road - Gandhinagar Highway,
              Ahmedabad - 380054
            </span>
          </div>

        </div>

      </div>

      {/* BOTTOM */}
      <div className="footer-bottom">
        <p>Terms & Conditions | Privacy Policy</p>
        <p>Copyright Sam Cab All rights reserved</p>
      </div>

    </footer>
  )
}

export default Footer