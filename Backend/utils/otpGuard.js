const otpState = new Map();

const keyFor = (scope, email) => `${scope}:${String(email || "").trim().toLowerCase()}`;

const getEntry = (scope, email) => {
  const key = keyFor(scope, email);
  const now = Date.now();
  const existing = otpState.get(key);
  if (!existing) {
    const created = {
      resetFailCount: 0,
      resetWindowStart: now,
      forgotCount: 0,
      forgotWindowStart: now,
      forgotCooldownUntil: 0,
      lockedUntil: 0,
    };
    otpState.set(key, created);
    return created;
  }
  return existing;
};

export const checkForgotAllowed = (scope, email) => {
  const now = Date.now();
  const entry = getEntry(scope, email);

  if (entry.forgotWindowStart + (60 * 60 * 1000) <= now) {
    entry.forgotWindowStart = now;
    entry.forgotCount = 0;
  }

  if (entry.forgotCooldownUntil > now) {
    return { allowed: false, retryAfterSec: Math.ceil((entry.forgotCooldownUntil - now) / 1000) };
  }

  if (entry.forgotCount >= 5) {
    entry.forgotCooldownUntil = now + (10 * 60 * 1000);
    return { allowed: false, retryAfterSec: 10 * 60 };
  }

  return { allowed: true, retryAfterSec: 0 };
};

export const recordForgotAttempt = (scope, email) => {
  const entry = getEntry(scope, email);
  entry.forgotCount += 1;
};

export const checkResetAllowed = (scope, email) => {
  const now = Date.now();
  const entry = getEntry(scope, email);

  if (entry.resetWindowStart + (30 * 60 * 1000) <= now) {
    entry.resetWindowStart = now;
    entry.resetFailCount = 0;
  }

  if (entry.lockedUntil > now) {
    return { allowed: false, retryAfterSec: Math.ceil((entry.lockedUntil - now) / 1000) };
  }

  return { allowed: true, retryAfterSec: 0 };
};

export const recordResetFailure = (scope, email) => {
  const now = Date.now();
  const entry = getEntry(scope, email);

  if (entry.resetWindowStart + (30 * 60 * 1000) <= now) {
    entry.resetWindowStart = now;
    entry.resetFailCount = 0;
  }

  entry.resetFailCount += 1;

  if (entry.resetFailCount >= 5) {
    entry.lockedUntil = now + (15 * 60 * 1000);
  }
};

export const clearResetFailures = (scope, email) => {
  const entry = getEntry(scope, email);
  entry.resetFailCount = 0;
  entry.lockedUntil = 0;
  entry.resetWindowStart = Date.now();
};
