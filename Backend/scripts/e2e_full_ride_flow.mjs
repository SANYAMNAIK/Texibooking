const base = "http://localhost:3003";
const stamp = `${Date.now()}_${Math.floor(Math.random() * 1e9)}`;
const userEmail = `full_user_${stamp}@test.com`;
const vendorEmail = `full_vendor_${stamp}@test.com`;
const password = "Pass@12345";
const userMobile = `9${String(Math.floor(100000000 + Math.random() * 900000000))}`;
const vendorMobile = `8${String(Math.floor(100000000 + Math.random() * 900000000))}`;
const plateSuffix = String(Math.floor(1000 + Math.random() * 9000));

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function req(method, path, body, token, attempts = 4) {
  let lastErr = null;
  for (let i = 1; i <= attempts; i++) {
    try {
      const res = await fetch(`${base}${path}`, {
        method,
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      let data = {};
      try { data = await res.json(); } catch {}
      return { ok: res.ok, status: res.status, data };
    } catch (err) {
      lastErr = err;
      if (i < attempts) await wait(300 * i);
    }
  }
  throw lastErr;
}
function out(step, payload) { console.log(`STEP: ${step}`); console.log(JSON.stringify(payload, null, 2)); }

(async () => {
  out("RUN", { base, stamp, userEmail, vendorEmail, userMobile, vendorMobile });

  const userReg = await req("POST", "/api/v1/user/register", {
    firstName: "Flow",
    lastName: "User",
    email: userEmail,
    mobile: userMobile,
    password,
  });
  out("user/register", { status: userReg.status, message: userReg.data?.message });
  if (!userReg.ok) process.exit(1);
  const userToken = userReg.data.token;

  const vendorReg = await req("POST", "/api/v1/vendor/register", {
    firstName: "Flow",
    lastName: "Vendor",
    email: vendorEmail,
    mobile: vendorMobile,
    password,
  });
  out("vendor/register", { status: vendorReg.status, message: vendorReg.data?.message });
  if (!vendorReg.ok) process.exit(1);
  const vendorToken = vendorReg.data.token;

  const vehicle = await req("POST", "/api/v1/vendor/vehicles", {
    vehicleType: "auto",
    model: "Bajaj RE",
    color: "Yellow",
    numberPlate: `GJ01${plateSuffix}`,
  }, vendorToken);
  out("vendor/vehicles", { status: vehicle.status, message: vehicle.data?.message, vehicleId: vehicle.data?.vehicle?._id });
  if (!vehicle.ok) process.exit(1);
  const vehicleId = vehicle.data.vehicle._id;

  const rideCreate = await req("POST", "/api/v1/user/rides", {
    fromAddress: "Paldi, Ahmedabad",
    toAddress: "Kochrab, Ahmedabad",
    fromLat: 23.0115,
    fromLon: 72.5636,
    toLat: 23.015,
    toLon: 72.556,
    distanceKm: 1.0,
    durationMinutes: 4,
    routeSource: "fallback",
    vehicleId: "auto",
    vehicleName: "Auto",
    fare: 90,
    etaMinutes: 4,
    pickupTiming: "now",
    rideFor: "me",
    paymentType: "cash",
    autoAssign: false,
    fareBreakdown: {
      baseFare: 30,
      distanceFare: 15,
      timeFare: 4,
      surgeAmount: 0,
      taxes: 4,
      total: 90,
      surgeMultiplier: 1,
    },
  }, userToken);
  out("user/rides(create)", {
    status: rideCreate.status,
    message: rideCreate.data?.message,
    bookingId: rideCreate.data?.ride?.bookingId,
    statusNow: rideCreate.data?.ride?.status,
    pickupOtp: rideCreate.data?.ride?.pinCode || null,
  });
  if (!rideCreate.ok) process.exit(1);

  const bookingId = rideCreate.data.ride?.bookingId;
  const pickupOtp = String(rideCreate.data.ride?.pinCode || "").trim();
  if (!bookingId || !pickupOtp) process.exit(2);

  const accept = await req("POST", `/api/v1/vendor/rides/${bookingId}/accept`, { vehicleId }, vendorToken);
  out("vendor/rides/accept", { status: accept.status, message: accept.data?.message, rideStatus: accept.data?.ride?.status });
  if (!accept.ok) process.exit(3);

  const arriving = await req("POST", `/api/v1/vendor/rides/${bookingId}/status`, { status: "arriving", etaMinutes: 3 }, vendorToken);
  out("vendor/status(arriving)", { status: arriving.status, message: arriving.data?.message, rideStatus: arriving.data?.ride?.status });
  if (!arriving.ok) process.exit(4);

  const ongoing = await req("POST", `/api/v1/vendor/rides/${bookingId}/status`, { status: "ongoing", pickupOtp }, vendorToken);
  out("vendor/status(ongoing)", { status: ongoing.status, message: ongoing.data?.message, rideStatus: ongoing.data?.ride?.status });
  if (!ongoing.ok) process.exit(5);

  const completed = await req("POST", `/api/v1/vendor/rides/${bookingId}/status`, { status: "completed" }, vendorToken);
  out("vendor/status(completed)", { status: completed.status, message: completed.data?.message, rideStatus: completed.data?.ride?.status });
  if (!completed.ok) process.exit(6);

  const userRides = await req("GET", "/api/v1/user/rides", null, userToken);
  const finalRide = (userRides.data?.rides || []).find((r) => r.bookingId === bookingId);
  out("user/rides(final-check)", {
    status: userRides.status,
    bookingId,
    finalStatus: finalRide?.status,
    driverVendorId: finalRide?.driver?.vendorId || null,
  });

  const pass = finalRide?.status === "completed";
  out("E2E_RESULT", { pass, expected: "completed", got: finalRide?.status || null, bookingId });
  process.exit(pass ? 0 : 7);
})();
