import React,{useState , useEffect} from "react";
import "../css/About.css";
import banner from "../assets/about-banner.jpg";
import car from "../assets/car.png";
import CountUp from "react-countup";
import { FaCar, FaCity, FaHandshake, FaUsers } from "react-icons/fa";
import { FaHandPointer, FaUserTie, FaMapMarkerAlt, FaHome } from "react-icons/fa";

const About = () => {

   const [vehicles,setVehicles] = useState(0);
  const [cities,setCities] = useState(0);
  const [partners,setPartners] = useState(0);
  const [passengers,setPassengers] = useState(0);

  useEffect(()=>{

    let v = 0;
    let c = 0;
    let p = 0;
    let ps = 0;

    const interval = setInterval(()=>{

      if(v < 5000) v += 100;
      if(c < 100) c += 2;
      if(p < 1000) p += 20;
      if(ps < 1500) ps += 30;

      setVehicles(v);
      setCities(c);
      setPartners(p);
      setPassengers(ps);

      if(v >= 5000 && c >= 100 && p >= 1000 && ps >= 1500){
        clearInterval(interval);
      }

    },30);

  },[]);

  return (
    <div className="about-page">

      {/* HERO BANNER */}
      <div className="about-hero">
        <img src={banner} alt="banner" />
        <h1>About Us</h1>
      </div>

      {/* ABOUT CONTENT */}
      <div className="about-content">

        <div className="about-text">
          <h2>Trusted Cab Services in India</h2>

          <p>
            It is a long established fact that a reader will be distracted
            by the readable content of a page when looking at its layout.
            The point of using Lorem Ipsum is that it has a more-or-less
            normal distribution of letters.
          </p>

          <button className="about-btn">Read More</button>
        </div>

        <div className="about-image">
          <img src={car} alt="car" />
        </div>

      </div>

      <div className="stats-section">

      <div className="stats-overlay">

        <div className="stat-card">
          <FaCar className="stat-icon"/>
          <h2>{vehicles}</h2>
          <p>Vehicles</p>
        </div>

        <div className="stat-card">
          <FaCity className="stat-icon"/>
          <h2>{cities}+</h2>
          <p>Cities</p>
        </div>

        <div className="stat-card">
          <FaHandshake className="stat-icon"/>
          <h2>{partners}</h2>
          <p>Entrepreneurs Partners</p>
        </div>

        <div className="stat-card">
          <FaUsers className="stat-icon"/>
          <h2>{passengers}</h2>
          <p>Passengers</p>
        </div>

      </div>

    </div>

    <div className="how-container">

      <h2 className="how-title">How It Works</h2>

      <div className="how-grid">

        <div className="how-card">
          <div className="how-icon">
            <FaHandPointer />
          </div>
          <h3>Book In Just 2 Tabs</h3>
          <p>
            It is a long established fact that a reader will be distracted by
            the readable content of a page when looking at its layout.
          </p>
        </div>

        <div className="how-card">
          <div className="how-icon">
            <FaUserTie />
          </div>
          <h3>Get a Driver</h3>
          <p>
            It is a long established fact that a reader will be distracted by
            the readable content of a page when looking at its layout.
          </p>
        </div>

        <div className="how-card">
          <div className="how-icon">
            <FaMapMarkerAlt />
          </div>
          <h3>Track Your Driver</h3>
          <p>
            It is a long established fact that a reader will be distracted by
            the readable content of a page when looking at its layout.
          </p>
        </div>

        <div className="how-card">
          <div className="how-icon">
            <FaHome />
          </div>
          <h3>Arrive Safely</h3>
          <p>
            It is a long established fact that a reader will be distracted by
            the readable content of a page when looking at its layout.
          </p>
        </div>

      </div>

    </div>

    </div>
  );
};

export default About;