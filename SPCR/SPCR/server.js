'use strict';

require('dotenv').config();
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');

const {
  RAZORPAY_KEY_ID,
  RAZORPAY_KEY_SECRET,
  COURSE_FEE_INR = '1500',
  GOOGLE_FORM_ACTION_URL,
  GOOGLE_FORM_ENTRY_MAP,
  PORT = 3000,
} = process.env;

if (!RAZORPAY_KEY_ID || !RAZORPAY_KEY_SECRET) {
  console.error('Missing RAZORPAY_KEY_ID or RAZORPAY_KEY_SECRET. Copy .env.example to .env and fill it in.');
  process.exit(1);
}

// The fee is decided here, never by the browser.
const AMOUNT_PAISE = Math.round(Number(COURSE_FEE_INR) * 100);
const CURRENCY = 'INR';
const RZP_API = 'https://api.razorpay.com/v1';
const rzpAuth = 'Basic ' + Buffer.from(`${RAZORPAY_KEY_ID}:${RAZORPAY_KEY_SECRET}`).toString('base64');

let entryMap = {};
try { entryMap = GOOGLE_FORM_ENTRY_MAP ? JSON.parse(GOOGLE_FORM_ENTRY_MAP) : {}; }
catch { console.error('GOOGLE_FORM_ENTRY_MAP is not valid JSON; ignoring it.'); }

const app = express();
app.set('trust proxy', 1);
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", 'https://checkout.razorpay.com'],
      frameSrc: ["'self'", 'https://api.razorpay.com', 'https://checkout.razorpay.com'],
      connectSrc: ["'self'", 'https://api.razorpay.com', 'https://lumberjack.razorpay.com'],
      imgSrc: ["'self'", 'data:', 'https://*.razorpay.com'],
      styleSrc: ["'self'", "'unsafe-inline'"],
      formAction: ["'self'"],
      objectSrc: ["'none'"],
    },
  },
}));
app.use(express.json({ limit: '10kb' }));
app.use('/api/', rateLimit({ windowMs: 15 * 60 * 1000, limit: 60, standardHeaders: true, legacyHeaders: false }));
app.use(express.static(path.join(__dirname, 'public')));

const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, max);

function parseRegistration(body) {
  const r = {
    name: clean(body.name, 80),
    email: clean(body.email, 120).toLowerCase(),
    phone: clean(body.phone, 10),
    organisation: clean(body.organisation, 120),
    status: clean(body.status, 40),
    level: clean(body.level, 40),
  };
  const ok =
    r.name.length >= 2 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r.email) &&
    /^[6-9]\d{9}$/.test(r.phone) &&
    r.organisation &&
    ['Student', 'Research scholar', 'Faculty', 'Working professional'].includes(r.status) &&
    ['Beginner', 'Some experience', 'Comfortable'].includes(r.level) &&
    body.consent === true;
  return ok ? r : null;
}

async function rzp(method, endpoint, body) {
  const res = await fetch(RZP_API + endpoint, {
    method,
    headers: { Authorization: rzpAuth, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error((json.error && json.error.description) || 'Payment provider error');
    err.status = res.status;
    throw err;
  }
  return json;
}

app.get('/api/config', (_req, res) => res.json({ amount: AMOUNT_PAISE, currency: CURRENCY }));

// 1) Create an order. The amount is fixed server-side; registration details ride along in the order notes.
app.post('/api/create-order', async (req, res) => {
  const reg = parseRegistration(req.body || {});
  if (!reg) return res.status(400).json({ error: 'Please fill in all fields correctly.' });
  try {
    const order = await rzp('POST', '/orders', {
      amount: AMOUNT_PAISE,
      currency: CURRENCY,
      receipt: 'spc_' + crypto.randomBytes(8).toString('hex'),
      notes: reg,
    });
    res.json({ orderId: order.id, amount: order.amount, currency: order.currency, keyId: RAZORPAY_KEY_ID });
  } catch (e) {
    console.error('create-order failed:', e.message);
    res.status(502).json({ error: 'Could not start the payment. Please try again.' });
  }
});

const processed = new Set(); // payment ids already recorded (guards against duplicate rows)

async function recordRegistration(reg, paymentId, orderId) {
  const row = { time: new Date().toISOString(), paymentId, orderId, ...reg };
  fs.appendFileSync(path.join(__dirname, 'registrations.jsonl'), JSON.stringify(row) + '\n');

  if (GOOGLE_FORM_ACTION_URL && Object.keys(entryMap).length) {
    const params = new URLSearchParams();
    for (const [field, entryId] of Object.entries(entryMap)) {
      const value = field === 'paymentId' ? paymentId : field === 'orderId' ? orderId : reg[field];
      if (value !== undefined) params.append(entryId, value);
    }
    const r = await fetch(GOOGLE_FORM_ACTION_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params,
      redirect: 'manual',
    });
    if (r.status >= 400) console.error('Google Form submission returned', r.status);
  }
}

// 2) Verify the payment signature, then confirm with Razorpay before recording anything.
app.post('/api/verify-payment', async (req, res) => {
  const { razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: signature } = req.body || {};
  if (![orderId, paymentId, signature].every((v) => typeof v === 'string' && v.length < 100)) {
    return res.status(400).json({ error: 'Invalid payment details.' });
  }

  const expected = crypto.createHmac('sha256', RAZORPAY_KEY_SECRET).update(`${orderId}|${paymentId}`).digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(400).json({ error: 'Payment verification failed.' });
  }

  try {
    let payment = await rzp('GET', `/payments/${paymentId}`);
    if (payment.order_id !== orderId || payment.amount !== AMOUNT_PAISE || payment.currency !== CURRENCY) {
      return res.status(400).json({ error: 'Payment details do not match the order.' });
    }
    if (payment.status === 'authorized') {
      payment = await rzp('POST', `/payments/${paymentId}/capture`, { amount: AMOUNT_PAISE, currency: CURRENCY });
    }
    if (payment.status !== 'captured') {
      return res.status(402).json({ error: 'Payment was not completed.' });
    }

    if (!processed.has(paymentId)) {
      const order = await rzp('GET', `/orders/${orderId}`);
      const reg = parseRegistration({ ...order.notes, consent: true });
      if (!reg) return res.status(500).json({ error: 'Registration details were missing. Contact the organisers with your payment ID.' });
      await recordRegistration(reg, paymentId, orderId);
      processed.add(paymentId);
    }
    res.json({ ok: true, paymentId });
  } catch (e) {
    console.error('verify-payment failed:', e.message);
    res.status(502).json({ error: 'Could not confirm the payment right now.' });
  }
});

app.listen(PORT, () => console.log(`Scientific Python registration running on http://localhost:${PORT}`));
