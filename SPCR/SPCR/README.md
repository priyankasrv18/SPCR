# Scientific Python Course Registration (SPCR)

A registration website with secure online payment. Registrations are confirmed only after the payment is verified, then sent to your Google Form.

## How payment stays safe

- Card, UPI and net banking details are entered in Razorpay's hosted checkout. They never touch this site or its server.
- The fee is set on the server (`COURSE_FEE_INR`), so the browser cannot change the price.
- After payment, the server checks Razorpay's signature (HMAC-SHA256), then fetches the payment from Razorpay to confirm the order, amount and status.
- Only a verified payment is written to the Google Form. Fake or failed payments are never recorded.
- Secrets live in `.env`, which is git-ignored. Never put your Razorpay secret in the frontend or commit it.
- Security headers (helmet, CSP), rate limiting and input validation are on by default.

## Run locally

```bash
npm install
cp .env.example .env     # then fill in your keys
npm start                # http://localhost:3000
```

Use Razorpay **test** keys first (`rzp_test_...`). Test card: 4111 1111 1111 1111, any future expiry, any CVV.

## Connect your Google Form

1. Open your Google Form, then use the three-dot menu > **Get pre-filled link**.
2. Fill every question with a sample value (for example "name", "email"), click **Get link**, and copy it.
3. In that link, each `entry.123456789=value` pair tells you which question has which id.
4. Set `GOOGLE_FORM_ACTION_URL` to the form's link with `/viewform...` replaced by `/formResponse`.
5. Put the ids into `GOOGLE_FORM_ENTRY_MAP` in `.env`.
6. Add short-answer questions for **Payment ID** and **Order ID** so each row shows its payment.

Until this is set, registrations are still saved to `registrations.jsonl` on the server so nothing is lost.

## Deploy

The server needs Node 18+ and must run over HTTPS (Render, Railway, Fly.io or any VPS). GitHub Pages alone cannot host this, because the payment verification needs a server. Set the same variables from `.env` in your host's dashboard.

## Files

- `public/` the website (HTML, CSS, JS)
- `server.js` order creation, payment verification, Google Form submission
- `.env.example` configuration template
