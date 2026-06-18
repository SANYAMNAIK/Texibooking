const base = "http://localhost:3003";
const runId = Date.now();
const userEmail = `e2e_user_${runId}@test.com`;
const vendorEmail = `e2e_vendor_${runId}@test.com`;
const password = "Pass@12345";

async function req(method, path, body, token) {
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
}

(async () => {
  console.log("RUN", runId);

  const userReg = await req("POST", "/api/v1/user/register", {
    firstName: "E2E",
    lastName: "User",
    email: userEmail,
    mobile: `9000${String(runId).slice(-6)}`,
    password,
  });
  console.log("user/register", userReg.status, userReg.data.message);
  if (!userReg.ok) process.exit(1);
  const userToken = userReg.data.token;

  const vendorReg = await req("POST", "/api/v1/vendor/register", {
    firstName: "E2E",
    lastName: "Vendor",
    email: vendorEmail,
    mobile: `9010${String(runId).slice(-6)}`,
    password,
  });
  console.log("vendor/register", vendorReg.status, vendorReg.data.message);
  if (!vendorReg.ok) process.exit(1);
  const vendorToken = vendorReg.data.token;

  const vehicle = await req("POST", "/api/v1/vendor/vehicles", {
    vehicleType: "auto",
    model: "Bajaj RE",
    color: "Yellow",
    numberPlate: `GJ01${String(runId).slice(-4)}`,
  }, vendorToken);
  console.log("vendor/vehicles", vehicle.status, vehicle.data.message);
  if (!vehicle.ok) process.exit(1);
  const vehicleId = vehicle.data.vehicle?._id;

  let bookingId = "";
  let rideAccept = null;
  for (let attempt = 1; attempt <= 5; attempt++) {
    const rideCreate = await req("POST", "/api/v1/user/rides", {
      fromAddress: "Paldi, Ahmedabad",
      toAddress: "Ambawadi, Ahmedabad",
      fromLat: 23.0115,
      fromLon: 72.5636,
      toLat: 23.0225,
      toLon: 72.5714,
      distanceKm: 3.2,
      durationMinutes: 12,
      routeSource: "fallback",
      vehicleId: "auto",
      vehicleName: "Auto",
      fare: 120,
      etaMinutes: 4,
      pickupTiming: "now",
      rideFor: "me",
      paymentType: "cash",
      autoAssign: false,
      fareBreakdown: {
        baseFare: 30,
        distanceFare: 60,
        timeFare: 15,
        surgeAmount: 0,
        taxes: 5,
        total: 110,
        surgeMultiplier: 1,
      },
    }, userToken);
    console.log(`user/rides(create)#${attempt}`, rideCreate.status, rideCreate.data.message);
    if (!rideCreate.ok) {
      console.log(JSON.stringify(rideCreate.data, null, 2));
      process.exit(1);
    }

    bookingId = rideCreate.data.ride?.bookingId;
    console.log("bookingId", bookingId);

    rideAccept = await req("POST", `/api/v1/vendor/rides/${bookingId}/accept`, {
      vehicleId,
    }, vendorToken);
    console.log(`vendor/rides/accept#${attempt}`, rideAccept.status, rideAccept.data.message);

    if (rideAccept.ok) {
      break;
    }

    if (rideAccept.status !== 409) {
      console.log(JSON.stringify(rideAccept.data, null, 2));
      process.exit(1);
    }
  }

  if (!rideAccept?.ok) {
    console.log("Could not secure a searching ride for this vendor after retries.");
    process.exit(1);
  }

  const userRides = await req("GET", "/api/v1/user/rides", null, userToken);
  const createdRide = (userRides.data.rides || []).find((r) => r.bookingId === bookingId);
  console.log("user ride status", createdRide?.status, "driverVendorId", createdRide?.driver?.vendorId || "-");

  const activeRide = await req("GET", "/api/v1/vendor/rides/active", null, vendorToken);
  console.log("vendor active ride", activeRide.status, activeRide.data?.ride?.bookingId || null, activeRide.data?.ride?.status || null);

  const pass = createdRide?.status === "driver_assigned" && String(createdRide?.driver?.vendorId || "") !== "";
  console.log(pass ? "E2E_RESULT: PASS" : "E2E_RESULT: FAIL");
  if (!pass) process.exit(2);
})();
