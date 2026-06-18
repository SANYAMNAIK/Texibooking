import React, { useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import { useNavigate } from 'react-router-dom';
import { jsPDF } from 'jspdf';
import { activateStoredSession, safeParseAuthUser } from '../utils/authStorage';
import '../css/MyRides.css';

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || 'http://localhost:3003';

const normalizeBaseUrl = (value = '') => String(value || '').trim().replace(/\/+$/, '');

const getApiBaseCandidates = () => {
  const set = new Set();
  const envBase = normalizeBaseUrl(API_BASE_URL);
  if (envBase) set.add(envBase);

  if (typeof window !== 'undefined') {
    const { protocol, hostname } = window.location;
    if (hostname) {
      set.add(normalizeBaseUrl(`${protocol}//${hostname}:3003`));
    }
  }

  set.add('http://localhost:3003');
  set.add('http://127.0.0.1:3003');

  return Array.from(set).filter(Boolean);
};

const formatBookingTime = (value) => {
  if (!value) return 'N/A';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'N/A';
  return date.toLocaleString();
};

const formatCurrency = (value, currency = 'INR') => {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return '-';
  return `${String(currency || 'INR').toUpperCase()} ${numeric.toFixed(2)}`;
};

const formatAny = (value) => {
  if (value === null || value === undefined || value === '') return '-';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
};

const toTitle = (value = '') => String(value).replace(/[_-]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

const MyRides = () => {
  const navigate = useNavigate();
  const [rides, setRides] = useState([]);
  const [loading, setLoading] = useState(true);
  const [isOnline, setIsOnline] = useState(typeof navigator !== 'undefined' ? navigator.onLine : true);
  const [status, setStatus] = useState({ type: '', message: '' });
  const [ratingByRide, setRatingByRide] = useState({});
  const [feedbackByRide, setFeedbackByRide] = useState({});
  const [issueCategoryByRide, setIssueCategoryByRide] = useState({});
  const [issueNoteByRide, setIssueNoteByRide] = useState({});
  const [ratingLoadingByRide, setRatingLoadingByRide] = useState({});
  const [issueLoadingByRide, setIssueLoadingByRide] = useState({});
  const [emailLoadingByRide, setEmailLoadingByRide] = useState({});
  const [apiBaseUrl, setApiBaseUrl] = useState(() => getApiBaseCandidates()[0] || normalizeBaseUrl(API_BASE_URL));
  const [expandedRideId, setExpandedRideId] = useState(null);

  const completedRides = useMemo(
    () => rides.filter((ride) => String(ride?.status || '').toLowerCase() === 'completed'),
    [rides]
  );
  const displayedRides = useMemo(
    () => (completedRides.length > 0 ? completedRides : rides),
    [completedRides, rides]
  );
  const showStatusBanner = Boolean(status.message) && (status.type !== 'error' || displayedRides.length === 0);

  const getStatusLabel = (value) => {
    const map = {
      searching: 'Searching',
      driver_assigned: 'Driver Assigned',
      arriving: 'Arriving',
      ongoing: 'Ongoing',
      completed: 'Completed',
      cancelled: 'Cancelled',
      confirmed: 'Searching',
      en_route: 'Arriving',
      no_driver: 'No driver available',
    };
    return map[String(value || '').toLowerCase()] || 'Searching';
  };

  const fetchRides = async () => {
    activateStoredSession();
    const token = localStorage.getItem('token');
    const authUser = safeParseAuthUser();
    const role = String(authUser?.role || localStorage.getItem('role') || '').toLowerCase();

    if (!token || role !== 'user') {
      setStatus({ type: 'error', message: 'Please login as user to view rides.' });
      setRides([]);
      setLoading(false);
      return;
    }

    try {
      setLoading(true);
      setStatus({ type: '', message: '' });
      const baseCandidates = [apiBaseUrl, ...getApiBaseCandidates()].filter(Boolean);
      const uniqueBases = [...new Set(baseCandidates)];

      let response = null;
      let fetchError = null;

      for (const base of uniqueBases) {
        try {
          response = await axios.get(`${base}/api/v1/user/rides`, {
            headers: {
              Authorization: `Bearer ${token}`,
            },
            timeout: 12000,
          });
          setApiBaseUrl(base);
          break;
        } catch (error) {
          fetchError = error;
          const statusCode = Number(error?.response?.status || 0);
          if ([401, 403].includes(statusCode)) {
            break;
          }
          if (error?.response && statusCode >= 400 && statusCode < 500) {
            continue;
          }
          if (error?.response) {
            break;
          }
        }
      }

      if (!response) {
        throw fetchError || new Error('Failed to fetch rides.');
      }

      const receivedRides = Array.isArray(response.data?.rides) ? response.data.rides : [];
      setRides(receivedRides);
      localStorage.setItem('myRidesCache', JSON.stringify(receivedRides));
    } catch (error) {
      let cachedRides = [];
      try {
        const raw = localStorage.getItem('myRidesCache');
        cachedRides = raw ? JSON.parse(raw) : [];
      } catch {
        cachedRides = [];
      }

      if (!isOnline && cachedRides.length > 0) {
        setRides(cachedRides);
        setStatus({ type: '', message: '' });
        return;
      }

      if (cachedRides.length > 0) {
        setRides(cachedRides);
        setStatus({ type: '', message: '' });
        return;
      }

      const networkHint = error?.code === 'ERR_NETWORK'
        ? 'Unable to reach server. Ensure backend is running on port 3003.'
        : '';

      setStatus({
        type: 'error',
        message: error.response?.data?.message || networkHint || 'Failed to fetch rides.',
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchRides();
  }, []);

  useEffect(() => {
    const onOnline = () => {
      setIsOnline(true);
      setStatus((prev) => (prev.type === 'error' ? { type: '', message: '' } : prev));
    };
    const onOffline = () => {
      setIsOnline(false);
      setStatus({ type: 'error', message: 'Offline mode: ride data may be stale until connection returns.' });
    };

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  const downloadRideInvoice = (ride) => {
    const subtotal = Number(ride?.receipt?.subtotal ?? ride?.fare ?? 0);
    const tax = Number(ride?.receipt?.tax ?? Math.round(subtotal * 0.05));
    const total = Number(ride?.receipt?.total ?? subtotal + tax);
    const currency = String(ride?.receipt?.currency || 'INR').toUpperCase();
    const invoiceNumber = `INV-${ride?.bookingId || 'SAMCAB'}`;
    const invoiceDate = new Date().toLocaleDateString('en-IN');

    const doc = new jsPDF({ unit: 'pt', format: 'a4' });
    const left = 48;
    const pageWidth = 595;
    const right = pageWidth - 48;
    let y = 62;

    doc.setFillColor(14, 116, 144);
    doc.rect(0, 0, pageWidth, 92, 'F');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(23);
    doc.setTextColor(255, 255, 255);
    doc.text('SamCab', left, 46);

    doc.setFontSize(11);
    doc.setFont('helvetica', 'normal');
    doc.text('City Taxi Mobility Services', left, 64);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(18);
    doc.text('TAX INVOICE', right, 46, { align: 'right' });
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10);
    doc.text(`Invoice No: ${invoiceNumber}`, right, 64, { align: 'right' });
    doc.text(`Invoice Date: ${invoiceDate}`, right, 80, { align: 'right' });

    y = 126;
    doc.setTextColor(17, 24, 39);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.text('Billed To', left, y);
    doc.text('Supplier Details', right, y, { align: 'right' });

    y += 18;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10);
    doc.text('Customer: SamCab Rider', left, y);
    doc.text('SamCab Mobility Pvt Ltd', right, y, { align: 'right' });
    y += 14;
    doc.text(`Booking ID: ${ride?.bookingId || '-'}`, left, y);
    doc.text('GSTIN: 27AAXCS9999M1ZL', right, y, { align: 'right' });
    y += 14;
    doc.text(`Booked At: ${ride?.bookedAt ? new Date(ride.bookedAt).toLocaleString() : '-'}`, left, y);
    doc.text('Place of Supply: India', right, y, { align: 'right' });

    y += 20;
    doc.setDrawColor(205, 218, 240);
    doc.line(left, y, right, y);
    y += 22;

    const rows = [
      ['From', ride?.fromAddress || '-'],
      ['To', ride?.toAddress || '-'],
      ['Vehicle', ride?.vehicleName || '-'],
      ['Distance', `${ride?.distanceKm || '-'} km`],
      ['Duration', `${ride?.durationMinutes || '-'} min`],
      ['Payment Type', String(ride?.paymentType || 'cash').toUpperCase()],
      ['Payment Status', String(ride?.paymentStatus || 'pending').toUpperCase()],
    ];

    rows.forEach(([label, value]) => {
      doc.setFont('helvetica', 'bold');
      doc.text(`${label}:`, left, y);
      doc.setFont('helvetica', 'normal');
      const wrapped = doc.splitTextToSize(String(value), 430);
      doc.text(wrapped, left + 110, y);
      y += Math.max(16, wrapped.length * 14);
    });

    y += 10;
    doc.setDrawColor(220, 232, 247);
    doc.line(left, y, right, y);
    y += 20;

    doc.setFillColor(245, 250, 255);
    doc.roundedRect(left, y - 14, 230, 80, 6, 6, 'F');
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10);
    doc.text('Tax Breakdown', left + 10, y + 4);
    doc.text('CGST 2.5% + SGST 2.5%', left + 10, y + 20);
    doc.text(`Tax Amount: ${currency} ${tax}`, left + 10, y + 36);
    doc.text('HSN/SAC: 996412', left + 10, y + 52);

    const totalBoxX = right - 210;
    doc.setFillColor(14, 116, 144);
    doc.roundedRect(totalBoxX, y - 14, 210, 88, 8, 8, 'F');

    doc.setFont('helvetica', 'bold');
    doc.setTextColor(255, 255, 255);
    doc.setFontSize(11);
    doc.text(`Subtotal: ${currency} ${subtotal}`, totalBoxX + 12, y + 8);
    doc.text(`GST (5%): ${currency} ${tax}`, totalBoxX + 12, y + 28);
    doc.setFontSize(14);
    doc.text(`Total: ${currency} ${total}`, totalBoxX + 12, y + 54);

    y += 96;
    doc.setTextColor(17, 24, 39);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10);
    doc.text('Payment Terms: Due on receipt.', left, y);
    y += 14;
    doc.text('This is a computer-generated invoice and does not require a signature.', left, y);

    y += 26;
    doc.setFontSize(10);
    doc.setFont('helvetica', 'normal');
    doc.text('Thank you for riding with SamCab.', left, y);

    doc.save(`${ride?.bookingId || 'ride'}-invoice.pdf`);
  };

  const emailRideInvoice = async (ride) => {
    const bookingId = ride?.bookingId;
    const token = localStorage.getItem('token');

    if (!bookingId || !token) {
      setStatus({ type: 'error', message: 'Unable to email invoice right now.' });
      return;
    }

    try {
      setEmailLoadingByRide((prev) => ({ ...prev, [bookingId]: true }));
      setStatus({ type: '', message: '' });

      const response = await axios.post(
        `${apiBaseUrl}/api/v1/user/rides/${bookingId}/email-invoice`,
        {},
        { headers: { Authorization: `Bearer ${token}` } }
      );

      setStatus({
        type: 'success',
        message: response.data?.message || 'Invoice emailed successfully.',
      });
    } catch (error) {
      setStatus({
        type: 'error',
        message: error.response?.data?.message || 'Could not email invoice.',
      });
    } finally {
      setEmailLoadingByRide((prev) => ({ ...prev, [bookingId]: false }));
    }
  };

  const repeatRide = (ride) => {
    localStorage.setItem('repeatRideDraft', JSON.stringify({
      from: ride?.fromAddress || '',
      to: ride?.toAddress || '',
      fromLat: Number.isFinite(Number(ride?.fromLat)) ? Number(ride.fromLat) : null,
      fromLon: Number.isFinite(Number(ride?.fromLon)) ? Number(ride.fromLon) : null,
      toLat: Number.isFinite(Number(ride?.toLat)) ? Number(ride.toLat) : null,
      toLon: Number.isFinite(Number(ride?.toLon)) ? Number(ride.toLon) : null,
    }));
    navigate('/');
  };

  const oneTapRebook = async (ride) => {
    if (!isOnline) {
      setStatus({ type: 'error', message: 'You are offline. Rebook needs internet.' });
      return;
    }

    const token = localStorage.getItem('token');
    if (!token) {
      setStatus({ type: 'error', message: 'Please login as user to rebook.' });
      return;
    }

    try {
      setStatus({ type: '', message: '' });

      const payload = {
        fromAddress: ride?.fromAddress || '',
        toAddress: ride?.toAddress || '',
        fromLat: Number.isFinite(Number(ride?.fromLat)) ? Number(ride.fromLat) : null,
        fromLon: Number.isFinite(Number(ride?.fromLon)) ? Number(ride.fromLon) : null,
        toLat: Number.isFinite(Number(ride?.toLat)) ? Number(ride.toLat) : null,
        toLon: Number.isFinite(Number(ride?.toLon)) ? Number(ride.toLon) : null,
        distanceKm: Number(ride?.distanceKm || 1),
        durationMinutes: Number(ride?.durationMinutes || 5),
        routeSource: ride?.routeSource || 'fallback',
        vehicleId: ride?.vehicleId || 'bike',
        vehicleName: ride?.vehicleName || 'Bike',
        fare: Number(ride?.fare || 50),
        etaMinutes: Number(ride?.etaMinutes || 4),
        pickupTiming: 'now',
        rideFor: 'me',
        paymentType: ride?.paymentType || 'cash',
        paymentMethodId: ride?.paymentMethodId || null,
        fareBreakdown: ride?.fareBreakdown || null,
      };

      const response = await axios.post(`${apiBaseUrl}/api/v1/user/rides`, payload, {
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
      });

      const newRide = response.data?.ride;
      if (newRide) {
        localStorage.setItem('bookingReceipt', JSON.stringify({
          bookingId: newRide.bookingId,
          vehicleName: newRide.vehicleName,
          fare: newRide.fare,
          etaMinutes: newRide.etaMinutes,
          pickupAt: newRide.pickupTiming === 'schedule' ? 'Scheduled pickup' : `Pickup in ${newRide.etaMinutes} min`,
          rider: newRide.rideFor === 'other' ? 'Someone else' : 'You',
          status: newRide.status,
          bookedAt: newRide.bookedAt,
          paymentStatus: newRide.paymentStatus,
          paymentType: newRide.paymentType,
          receipt: newRide.receipt || null,
          vehicleId: newRide.vehicleId,
          fareBreakdown: newRide.fareBreakdown || null,
          routeSource: newRide.routeSource || 'fallback',
        }));
      }

      setStatus({ type: 'success', message: 'Rebooked successfully. Redirecting to Home...' });
      setTimeout(() => navigate('/'), 500);
    } catch (error) {
      setStatus({
        type: 'error',
        message: error.response?.data?.message || 'Could not rebook right now.',
      });
    }
  };

  const submitRideRating = async (ride) => {
    const bookingId = ride?.bookingId;
    const rating = Number(ratingByRide[bookingId] || 0);
    const feedback = String(feedbackByRide[bookingId] || '').trim();

    if (!bookingId || rating < 1 || rating > 5) {
      setStatus({ type: 'error', message: 'Please choose rating between 1 and 5.' });
      return;
    }

    const token = localStorage.getItem('token');

    try {
      setRatingLoadingByRide((prev) => ({ ...prev, [bookingId]: true }));

      const response = await axios.post(
        `${apiBaseUrl}/api/v1/user/rides/${bookingId}/rate`,
        { rating, feedback },
        { headers: { Authorization: `Bearer ${token}` } }
      );

      const updatedRide = response.data?.ride;
      if (updatedRide) {
        setRides((prev) => prev.map((item) => (item.bookingId === bookingId ? updatedRide : item)));
      }

      setStatus({ type: 'success', message: 'Rating submitted.' });
    } catch (error) {
      setStatus({
        type: 'error',
        message: error.response?.data?.message || 'Could not submit rating.',
      });
    } finally {
      setRatingLoadingByRide((prev) => ({ ...prev, [bookingId]: false }));
    }
  };

  const submitTripIssue = async (ride) => {
    const bookingId = ride?.bookingId;
    const category = String(issueCategoryByRide[bookingId] || '').trim();
    const note = String(issueNoteByRide[bookingId] || '').trim();

    if (!bookingId || !category) {
      setStatus({ type: 'error', message: 'Please select issue category.' });
      return;
    }

    const token = localStorage.getItem('token');

    try {
      setIssueLoadingByRide((prev) => ({ ...prev, [bookingId]: true }));

      const response = await axios.post(
        `${apiBaseUrl}/api/v1/user/rides/${bookingId}/report-issue`,
        { category, note },
        { headers: { Authorization: `Bearer ${token}` } }
      );

      const updatedRide = response.data?.ride;
      if (updatedRide) {
        setRides((prev) => prev.map((item) => (item.bookingId === bookingId ? updatedRide : item)));
      }

      setStatus({ type: 'success', message: 'Issue reported.' });
    } catch (error) {
      setStatus({
        type: 'error',
        message: error.response?.data?.message || 'Could not report issue.',
      });
    } finally {
      setIssueLoadingByRide((prev) => ({ ...prev, [bookingId]: false }));
    }
  };

  return (
    <section className="my-rides-page">
      <div className="my-rides-head">
        <h1>My Rides</h1>
        <button type="button" onClick={fetchRides}>Refresh</button>
      </div>

      {!isOnline && (
        <p className="my-rides-status error">You are offline. Some actions are disabled until internet is back.</p>
      )}

      {showStatusBanner && (
        <p className={`my-rides-status ${status.type}`}>{status.message}</p>
      )}

      {!loading && rides.length > 0 && (
        <p className="my-rides-summary">Showing {completedRides.length} completed ride(s) out of {rides.length} total.</p>
      )}

      {loading ? (
        <p className="my-rides-loading">Loading your rides...</p>
      ) : rides.length === 0 ? (
        <div className="my-rides-empty">
          <h3>No rides yet</h3>
          <p>Book your first trip from the home page and it will appear here.</p>
        </div>
      ) : (
        <div className="my-rides-list">
          {completedRides.length === 0 && (
            <p className="my-rides-summary">No completed rides yet, showing all ride history.</p>
          )}
          {displayedRides.map((ride) => {
            const rideStatus = String(ride.status || 'searching').toLowerCase();
            const rideStatusLabel = getStatusLabel(ride.status || 'searching');
            const rideId = ride._id || ride.bookingId;
            const isExpanded = expandedRideId === rideId;
            const completionTime = ride.completedAt || ride.endedAt || ride.updatedAt;
            const paymentStatus = toTitle(ride.paymentStatus || '-');
            const paymentType = toTitle(ride.paymentType || '-');
            const driverMeta = [ride.driver?.vehicle, ride.driver?.plate].filter(Boolean).join(' / ');
            const subtotal = ride.receipt?.subtotal ?? ride.fare;
            const tax = ride.receipt?.tax ?? 0;
            const total = ride.receipt?.total ?? ride.fare;
            const bookedLabel = formatBookingTime(ride.bookedAt);

            return (
              <article className={`my-ride-card ${isExpanded ? 'is-expanded' : ''}`} key={rideId}>
                <button
                  type="button"
                  className="my-ride-card__summary"
                  onClick={() => setExpandedRideId((prev) => (prev === rideId ? null : rideId))}
                  aria-expanded={isExpanded}
                >
                  <div className="my-ride-card__summary-group">
                    <p>Booked on</p>
                    <h3>{bookedLabel}</h3>
                  </div>
                  <div className="my-ride-card__summary-group">
                    <p>Fare</p>
                    <h3>{formatCurrency(total, ride.receipt?.currency || 'INR')}</h3>
                  </div>
                  <span className={`ride-state ${rideStatus}`}>{rideStatusLabel}</span>
                  <span className="my-ride-card__toggle">{isExpanded ? 'Hide details' : 'View details'}</span>
                </button>

                {isExpanded && (
                  <div className="my-ride-card__details">
                    <div className="my-ride-card__header">
                      <div className="my-ride-card__title">
                        <p>Booking ID</p>
                        <h3>{ride.bookingId}</h3>
                        <span>{ride.fromAddress}</span>
                      </div>
                    </div>

                    <div className="my-ride-card__route">
                      <div className="my-ride-card__route-item">
                        <span>From</span>
                        <strong>{ride.fromAddress}</strong>
                      </div>
                      <div className="my-ride-card__route-item">
                        <span>To</span>
                        <strong>{ride.toAddress}</strong>
                      </div>
                    </div>

                    <div className="my-ride-metrics">
                      <div>
                        <span>Vehicle</span>
                        <strong>{formatAny(ride.vehicleName)}</strong>
                      </div>
                      <div>
                        <span>Distance</span>
                        <strong>{Number(ride.distanceKm || 0).toFixed(1)} km</strong>
                      </div>
                      <div>
                        <span>Duration</span>
                        <strong>{ride.durationMinutes} min</strong>
                      </div>
                      <div>
                        <span>Completed</span>
                        <strong>{formatBookingTime(completionTime)}</strong>
                      </div>
                    </div>

                    <div className="my-ride-panels">
                      <div className="my-ride-panel">
                        <h4>Trip Snapshot</h4>
                        <div className="my-ride-panel-grid">
                          <p><strong>Payment:</strong> {paymentType}</p>
                          <p><strong>Status:</strong> {paymentStatus}</p>
                          <p><strong>ETA:</strong> {formatAny(ride.etaMinutes)} min</p>
                          <p><strong>Route Source:</strong> {formatAny(ride.routeSource)}</p>
                          <p><strong>Vehicle ID:</strong> {formatAny(ride.vehicleId)}</p>
                          <p><strong>Booked At:</strong> {bookedLabel}</p>
                        </div>
                      </div>

                      <div className="my-ride-panel">
                        <h4>Payment Breakdown</h4>
                        <div className="my-ride-panel-grid">
                          <p><strong>Subtotal:</strong> {formatCurrency(subtotal, ride.receipt?.currency || 'INR')}</p>
                          <p><strong>Tax:</strong> {formatCurrency(tax, ride.receipt?.currency || 'INR')}</p>
                          <p><strong>Total:</strong> {formatCurrency(total, ride.receipt?.currency || 'INR')}</p>
                          <p><strong>Currency:</strong> {formatAny(ride.receipt?.currency || 'INR')}</p>
                        </div>
                        {ride.fareBreakdown && typeof ride.fareBreakdown === 'object' && (
                          <div className="my-ride-breakdown-list">
                            {Object.entries(ride.fareBreakdown).map(([key, val]) => (
                              <p key={key}><strong>{toTitle(key)}:</strong> {formatAny(val)}</p>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>

                    {ride.driver?.name && (
                      <div className="my-ride-driver">
                        <div className="my-ride-driver__head">
                          <h4>Driver</h4>
                          {ride.issueReported ? <span>Issue reported</span> : null}
                        </div>
                        <p className="my-ride-driver__name">{ride.driver.name}</p>
                        {driverMeta ? <p className="my-ride-muted">{driverMeta}</p> : null}
                        {ride.driver?.vendorId ? <p className="my-ride-muted">Driver ID: {ride.driver.vendorId}</p> : null}
                        {ride.driver.phone ? <p className="my-ride-muted">Phone: {ride.driver.phone}</p> : null}
                      </div>
                    )}

                    <div className="my-ride-actions">
                      <button type="button" onClick={() => repeatRide(ride)}>Repeat Ride</button>
                      <button type="button" onClick={() => oneTapRebook(ride)} disabled={!isOnline}>One-Tap Rebook</button>
                      <button type="button" onClick={() => downloadRideInvoice(ride)}>Download Invoice</button>
                      <button
                        type="button"
                        onClick={() => emailRideInvoice(ride)}
                        disabled={Boolean(emailLoadingByRide[ride.bookingId]) || !isOnline}
                      >
                        {emailLoadingByRide[ride.bookingId] ? 'Sending...' : 'Email Invoice'}
                      </button>
                    </div>

                    <div className="my-ride-support-grid">
                      <div className="my-ride-support-card my-ride-feedback">
                        <label>Rate driver</label>
                        <select
                          value={ratingByRide[ride.bookingId] || ''}
                          onChange={(event) => setRatingByRide((prev) => ({ ...prev, [ride.bookingId]: event.target.value }))}
                        >
                          <option value="">Select</option>
                          <option value="1">1</option>
                          <option value="2">2</option>
                          <option value="3">3</option>
                          <option value="4">4</option>
                          <option value="5">5</option>
                        </select>
                        <textarea
                          rows="2"
                          placeholder="Feedback (optional)"
                          value={feedbackByRide[ride.bookingId] || ''}
                          onChange={(event) => setFeedbackByRide((prev) => ({ ...prev, [ride.bookingId]: event.target.value }))}
                        ></textarea>
                        <button
                          type="button"
                          onClick={() => submitRideRating(ride)}
                          disabled={Boolean(ratingLoadingByRide[ride.bookingId])}
                        >
                          {ratingLoadingByRide[ride.bookingId] ? 'Submitting...' : 'Submit Rating'}
                        </button>
                        {ride.riderRating ? <small>Rated: {ride.riderRating}/5</small> : null}
                      </div>

                      <div className="my-ride-support-card my-ride-issue">
                        <label>Report trip issue</label>
                        <select
                          value={issueCategoryByRide[ride.bookingId] || ''}
                          onChange={(event) => setIssueCategoryByRide((prev) => ({ ...prev, [ride.bookingId]: event.target.value }))}
                        >
                          <option value="">Select issue</option>
                          <option value="driver-behaviour">Driver behaviour</option>
                          <option value="route-issue">Wrong route</option>
                          <option value="payment-issue">Payment issue</option>
                          <option value="vehicle-issue">Vehicle issue</option>
                          <option value="other">Other</option>
                        </select>
                        <textarea
                          rows="2"
                          placeholder="Describe issue"
                          value={issueNoteByRide[ride.bookingId] || ''}
                          onChange={(event) => setIssueNoteByRide((prev) => ({ ...prev, [ride.bookingId]: event.target.value }))}
                        ></textarea>
                        <button
                          type="button"
                          onClick={() => submitTripIssue(ride)}
                          disabled={Boolean(issueLoadingByRide[ride.bookingId])}
                        >
                          {issueLoadingByRide[ride.bookingId] ? 'Reporting...' : 'Report Issue'}
                        </button>
                        {ride.issueReported ? <small>Issue submitted</small> : null}
                      </div>
                    </div>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
};

export default MyRides;
