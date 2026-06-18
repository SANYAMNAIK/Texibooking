import "dotenv/config";

const base = String(process.env.SMOKE_TARGET || process.env.LOAD_TARGET || `http://localhost:${process.env.PORT || 3003}`).replace(/\/$/, "");
const stamp = `${Date.now()}_${Math.floor(Math.random() * 1e9)}`;
const password = process.env.SMOKE_PASSWORD || "Pass@12345";
const userEmail = process.env.SMOKE_USER_EMAIL || `smoke_user_${stamp}@test.com`;
const vendorEmail = process.env.SMOKE_VENDOR_EMAIL || `smoke_vendor_${stamp}@test.com`;
const userMobile = process.env.SMOKE_USER_MOBILE || `9${String(Math.floor(100000000 + Math.random() * 900000000))}`;
const vendorMobile = process.env.SMOKE_VENDOR_MOBILE || `8${String(Math.floor(100000000 + Math.random() * 900000000))}`;
const plateNumber = process.env.SMOKE_VEHICLE_PLATE || `SMK${String(Math.floor(1000 + Math.random() * 9000))}`;

const steps = [];

function logStep(name, payload = {}) {
  const row = { name, ...payload };
  steps.push(row);
  console.log(JSON.stringify(row));
}

function fail(name, message, details = {}) {
  logStep(name, { ok: false, message, ...details });
  console.error(JSON.stringify({ result: "FAIL", failedStep: name, steps }, null, 2));
  process.exit(1);
}

async function request(method, path, body, token) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });

  let data = {};
  try {
    data = await response.json();
  } catch {
    data = {};
  }

  return { ok: response.ok, status: response.status, data };
}

async function expectOk(name, method, path, body, token) {
  const result = await request(method, path, body, token);
  logStep(name, {
    ok: result.ok,
    status: result.status,
    message: result.data?.message,
    bookingId: result.data?.ride?.bookingId,
  });

  if (!result.ok) {
    fail(name, result.data?.message || `Expected 2xx response, got ${result.status}`, { status: result.status, data: result.data });
  }

  return result;
}

async function main() {
  logStep("smoke:start", { ok: true, base, userEmail, vendorEmail });

  const health = await request("GET", "/health");
  logStep("health", { ok: health.ok, status: health.status, dbReady: health.data?.dbReady });
  if (!health.ok || health.data?.status !== "ok") {
    fail("health", "Health endpoint is not healthy", { status: health.status, data: health.data });
  }

  const unauthorized = await request("GET", "/api/v1/user/me");
  logStep("auth:unauthorized", { ok: unauthorized.status === 401, status: unauthorized.status });
  if (unauthorized.status !== 401) {
    fail("auth:unauthorized", "Protected user endpoint should reject missing token", { status: unauthorized.status, data: unauthorized.data });
  }

  const userReg = await expectOk("auth:user-register", "POST", "/api/v1/user/register", {
    firstName: "Smoke",
    lastName: "User",
    email: userEmail,
    mobile: userMobile,
    password,
  });
  const userToken = userReg.data?.token;
  if (!userToken) fail("auth:user-register", "User registration did not return a token", { data: userReg.data });

  const vendorReg = await expectOk("auth:vendor-register", "POST", "/api/v1/vendor/register", {
    firstName: "Smoke",
    lastName: "Vendor",
    email: vendorEmail,
    mobile: vendorMobile,
    password,
  });
  const vendorToken = vendorReg.data?.token;
  if (!vendorToken) fail("auth:vendor-register", "Vendor registration did not return a token", { data: vendorReg.data });

  await expectOk("auth:user-me", "GET", "/api/v1/user/me", null, userToken);
  await expectOk("auth:vendor-me", "GET", "/api/v1/vendor/me", null, vendorToken);

  const vehicle = await expectOk("vendor:add-vehicle", "POST", "/api/v1/vendor/vehicles", {
    vehicleType: "auto",
    model: "Smoke Auto",
    color: "Yellow",
    numberPlate: plateNumber,
  }, vendorToken);
  const vehicleId = vehicle.data?.vehicle?._id;
  if (!vehicleId) fail("vendor:add-vehicle", "Vehicle creation did not return vehicle._id", { data: vehicle.data });

  const rideCreate = await expectOk("ride:create", "POST", "/api/v1/user/rides", {
    fromAddress: "Paldi, Ahmedabad",
    toAddress: "Kochrab, Ahmedabad",
    fromLat: 23.0115,
    fromLon: 72.5636,
    toLat: 23.015,
    toLon: 72.556,
    distanceKm: 1.2,
    durationMinutes: 5,
    routeSource: "smoke",
    vehicleId: "auto",
    vehicleName: "Auto",
    vehicleType: "auto",
    fare: 95,
    etaMinutes: 4,
    pickupTiming: "now",
    rideFor: "me",
    paymentType: "cash",
    autoAssign: false,
    fareBreakdown: {
      baseFare: 30,
      distanceFare: 20,
      timeFare: 5,
      surgeAmount: 0,
      taxes: 5,
      total: 95,
      surgeMultiplier: 1,
    },
  }, userToken);

  const bookingId = rideCreate.data?.ride?.bookingId;
  if (!bookingId) fail("ride:create", "Ride creation did not return ride.bookingId", { data: rideCreate.data });

  const accept = await expectOk("vendor:accept-ride", "POST", `/api/v1/vendor/rides/${bookingId}/accept`, { vehicleId }, vendorToken);
  const acceptedStatus = accept.data?.ride?.status;
  if (acceptedStatus !== "driver_assigned") {
    fail("vendor:accept-ride", "Accepted ride did not move to driver_assigned", { status: acceptedStatus, data: accept.data });
  }

  const userRides = await expectOk("ride:verify-user-history", "GET", "/api/v1/user/rides", null, userToken);
  const createdRide = (userRides.data?.rides || []).find((ride) => ride.bookingId === bookingId);
  if (createdRide?.status !== "driver_assigned") {
    fail("ride:verify-user-history", "Created ride was not assigned in user history", { bookingId, ride: createdRide });
  }

  console.log(JSON.stringify({ result: "PASS", bookingId, base, steps }, null, 2));
}

main().catch((error) => {
  fail("smoke:uncaught", error?.message || "Uncaught smoke test failure", { stack: error?.stack });
});
