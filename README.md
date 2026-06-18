# Texibooking

A full-stack taxi booking and ride management system with customer booking, vendor/driver operations, admin management, live ride tracking, KYC workflows, payments, wallet features, invoices, support tickets, and real-time updates.

Built using React.js and Vite for the frontend, Node.js and Express.js for the backend, MongoDB for the database, Socket.IO for real-time communication, and Redis for active driver presence.

---

## Features

- User authentication with login, register, social login, and session expiry handling
- Customer ride booking with pickup and drop location selection
- Vehicle selection, fare estimate, ride status, cancellation, and ride history
- Vendor/driver dashboard with availability, vehicles, KYC, ride requests, active rides, and earnings
- Admin dashboard for users, drivers, KYC, rides, payments, reviews, support, and settings
- Real-time ride request dispatch and live driver location updates using Socket.IO
- Redis-based active driver presence for faster dispatch support
- Razorpay payment integration, wallet support, refunds, and split fare flow
- Cloudinary-based KYC document upload support
- Email notifications, contact form, invoices, and support tickets
- Chatbot support sessions for user assistance
- Responsive user, vendor, and admin interfaces

---

## Tech Stack

### Frontend

- React.js
- Vite
- React Router
- Axios
- Leaflet and React Leaflet
- Socket.IO Client
- React Icons

### Backend

- Node.js
- Express.js
- MongoDB
- Mongoose
- Socket.IO
- Redis
- JWT Authentication
- Razorpay
- Cloudinary
- Nodemailer

---

## Project Structure

```text
Texibooking/
├── Backend/
│   ├── controller/
│   ├── middleware/
│   ├── module/
│   ├── router/
│   ├── scripts/
│   ├── utils/
│   ├── app.js
│   └── package.json
│
├── texiBooking/
│   ├── public/
│   ├── src/
│   │   ├── assets/
│   │   ├── components/
│   │   ├── css/
│   │   └── utils/
│   ├── index.html
│   └── package.json
│
└── README.md
```

---

## Installation and Setup

### 1. Clone the Repository

```bash
git clone https://github.com/SANYAMNAIK/Texibooking.git
cd Texibooking
```

### 2. Backend Setup

```bash
cd Backend
npm install
```

Create a `.env` file using `.env.example` and add your MongoDB, JWT, email, Cloudinary, Razorpay, Redis, and OAuth configuration.

Start the backend:

```bash
npm run dev
```

Backend runs on:

```text
http://localhost:3003
```

### 3. Frontend Setup

```bash
cd ../texiBooking
npm install
```

Create a `.env` file using `.env.example` and add your frontend API and OAuth configuration.

Start the frontend:

```bash
npm run dev
```

Frontend runs on:

```text
http://localhost:5173
```

---

## Environment Variables

Backend environment file:

```text
Backend/.env
```

Frontend environment file:

```text
texiBooking/.env
```

Do not upload real `.env` files to GitHub. Use `.env.example` files to show required variable names.

---

## Useful Commands

### Frontend

```bash
npm run dev
npm run build
npm run lint
```

### Backend

```bash
npm run dev
npm start
npm run smoke:core
```

---

## Smoke Test

The backend includes a core smoke test for the main flow:

- Health check
- Auth guard check
- User registration
- Vendor registration
- Vehicle creation
- Ride creation
- Vendor ride acceptance
- User ride history verification

Run it with:

```bash
cd Backend
npm run smoke:core
```

---

## Author

Developed by **Sanyam Naik**.
