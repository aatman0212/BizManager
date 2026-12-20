let razorpayScriptPromise = null;

export function loadRazorpayScript() {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if (window.Razorpay) return Promise.resolve(true);

  if (!razorpayScriptPromise) {
    razorpayScriptPromise = new Promise((resolve) => {
      const existing = document.querySelector('script[src="https://checkout.razorpay.com/v1/checkout.js"]');
      if (existing) {
        existing.addEventListener('load', () => resolve(Boolean(window.Razorpay)));
        existing.addEventListener('error', () => {
          razorpayScriptPromise = null;
          resolve(false);
        });
        return;
      }

      const script = document.createElement('script');
      script.src = 'https://checkout.razorpay.com/v1/checkout.js';
      script.async = true;
      script.onload = () => resolve(Boolean(window.Razorpay));
      script.onerror = () => {
        razorpayScriptPromise = null;
        resolve(false);
      };
      document.body.appendChild(script);
    });
  }

  return razorpayScriptPromise;
}

export async function openRazorpayCheckout({
  keyId,
  orderId,
  amountPaise,
  currency = 'INR',
  businessName = 'BizManager',
  description = 'Invoice Payment',
  prefill = {},
  notes = {}
}) {
  const loaded = await loadRazorpayScript();
  if (!loaded || !window.Razorpay) {
    throw new Error('Could not load Razorpay Checkout SDK. Check your internet connection.');
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    const rzp = new window.Razorpay({
      key: keyId,
      amount: amountPaise,
      currency,
      name: businessName,
      description,
      order_id: orderId,
      prefill: {
        name: prefill.name || undefined,
        email: prefill.email || undefined,
        contact: prefill.contact || undefined
      },
      notes,
      theme: {
        color: '#0f766e'
      },
      modal: {
        ondismiss: () => {
          if (!settled) {
            settled = true;
            const err = new Error('Razorpay payment window closed.');
            err.cancelled = true;
            reject(err);
          }
        }
      },
      handler: (response) => {
        if (!settled) {
          settled = true;
          resolve(response);
        }
      }
    });

    rzp.on('payment.failed', (resp) => {
      if (!settled) {
        settled = true;
        reject(new Error(resp?.error?.description || 'Razorpay payment failed. Please try again.'));
      }
    });

    rzp.open();
  });
}
