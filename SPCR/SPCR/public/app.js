(() => {
  const form = document.getElementById('reg-form');
  const btn = document.getElementById('pay-btn');
  const errBox = document.getElementById('form-error');
  const success = document.getElementById('success');

  const showError = (msg) => { errBox.textContent = msg; errBox.hidden = !msg; };

  // Show the fee from the server so the page and the charge never disagree.
  fetch('/api/config')
    .then((r) => r.json())
    .then((c) => {
      document.getElementById('fee').textContent =
        `${c.currency === 'INR' ? '₹' : c.currency + ' '}${(c.amount / 100).toLocaleString('en-IN')}`;
    })
    .catch(() => { document.getElementById('fee').textContent = 'See registration form'; });

  const validate = (data) => {
    const bad = [];
    if (data.name.trim().length < 2) bad.push('name');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email)) bad.push('email');
    if (!/^[6-9]\d{9}$/.test(data.phone)) bad.push('phone');
    if (!data.organisation.trim()) bad.push('organisation');
    if (!data.status) bad.push('status');
    if (!data.level) bad.push('level');
    if (!data.consent) bad.push('consent');
    return bad;
  };

  const post = async (url, body) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || 'Something went wrong. Please try again.');
    return json;
  };

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    showError('');
    form.querySelectorAll('.invalid').forEach((el) => el.classList.remove('invalid'));

    const fd = new FormData(form);
    const data = {
      name: (fd.get('name') || '').toString().trim(),
      email: (fd.get('email') || '').toString().trim(),
      phone: (fd.get('phone') || '').toString().trim(),
      organisation: (fd.get('organisation') || '').toString().trim(),
      status: (fd.get('status') || '').toString(),
      level: (fd.get('level') || '').toString(),
      consent: form.elements.consent.checked,
    };

    const bad = validate(data);
    if (bad.length) {
      bad.forEach((n) => form.elements[n] && form.elements[n].classList.add('invalid'));
      showError('Please correct the highlighted fields.');
      return;
    }
    if (typeof Razorpay === 'undefined') {
      showError('The secure payment window could not load. Check your connection and try again.');
      return;
    }

    btn.disabled = true;
    btn.textContent = 'Opening secure checkout...';

    try {
      const order = await post('/api/create-order', data);

      const rzp = new Razorpay({
        key: order.keyId,
        order_id: order.orderId,
        amount: order.amount,
        currency: order.currency,
        name: 'Scientific Python Course',
        description: 'Course registration fee',
        prefill: { name: data.name, email: data.email, contact: data.phone },
        theme: { color: '#4b8bbe' },
        modal: {
          ondismiss: () => { btn.disabled = false; btn.textContent = 'Pay securely and register'; },
        },
        handler: async (resp) => {
          btn.textContent = 'Verifying payment...';
          try {
            const result = await post('/api/verify-payment', {
              razorpay_order_id: resp.razorpay_order_id,
              razorpay_payment_id: resp.razorpay_payment_id,
              razorpay_signature: resp.razorpay_signature,
            });
            document.getElementById('s-name').textContent = data.name;
            document.getElementById('s-pay').textContent = result.paymentId;
            form.hidden = true;
            success.hidden = false;
            success.scrollIntoView({ behavior: 'smooth', block: 'center' });
          } catch (err) {
            showError(`${err.message} If money was deducted, keep your payment ID ${resp.razorpay_payment_id} and contact the organisers.`);
            btn.disabled = false;
            btn.textContent = 'Pay securely and register';
          }
        },
      });
      rzp.on('payment.failed', (r) => {
        showError((r.error && r.error.description) || 'Payment failed. You have not been charged for a registration.');
        btn.disabled = false;
        btn.textContent = 'Pay securely and register';
      });
      rzp.open();
    } catch (err) {
      showError(err.message);
      btn.disabled = false;
      btn.textContent = 'Pay securely and register';
    }
  });
})();
