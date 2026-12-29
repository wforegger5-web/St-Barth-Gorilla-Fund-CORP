/* Apple Pay for the donation forms.
 *
 * OFF until WORKER_URL is filled in. While it is empty this file does nothing.
 * Before turning it on, the Fund needs Candid's free Seal of Transparency:
 * Apple requires it for US nonprofits that take donations with Apple Pay.
 *
 * WORKER_URL is the address of the Cloudflare Worker in thank-you-worker/.
 * It is public, not a secret. Never put PayPal's Secret key in this file.
 */
(function () {
  const WORKER_URL = '';

  const FUND = 'St. Barth Gorilla Fund Corp';
  const base = WORKER_URL.replace(/\/+$/, '');
  let setup;

  function loadScript(src, attrs) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      Object.entries(attrs || {}).forEach(([k, v]) => s.setAttribute(k, v));
      s.onload = resolve;
      s.onerror = () => reject(new Error('Could not load ' + src));
      document.head.appendChild(s);
    });
  }

  function canUse() {
    try { return !!(base && window.ApplePaySession && ApplePaySession.supportsVersion(4) && ApplePaySession.canMakePayments()); }
    catch (e) { return false; }
  }

  // Load PayPal's Apple Pay part once, apart from the normal PayPal buttons,
  // so a problem here can never affect them.
  function getSetup() {
    if (!setup) setup = (async () => {
      const res = await fetch(base + '/applepay/config');
      if (!res.ok) throw new Error('Worker config returned ' + res.status);
      const { clientId } = await res.json();
      await Promise.all([
        loadScript('https://www.paypal.com/sdk/js?client-id=' + encodeURIComponent(clientId) + '&currency=USD&components=applepay',
          { 'data-namespace': 'paypalApplePay' }),
        loadScript('https://applepay.cdn-apple.com/jsapi/1.latest/apple-pay-sdk.js', { crossorigin: 'anonymous' }),
      ]);
      const applepay = window.paypalApplePay.Applepay();
      const config = await applepay.config();
      if (!config.isEligible) throw new Error('PayPal says Apple Pay is not enabled for this account');
      return { applepay, config };
    })();
    return setup;
  }

  async function post(path, body) {
    const res = await fetch(base + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || 'Request failed');
      err.declined = data.error === 'declined';
      throw err;
    }
    return data;
  }

  /* options:
   *   container  element the button goes in
   *   getGift    returns { amount, description }, or null if not ready (after telling the donor)
   *   onStart / onEnd   lock and unlock the amount
   *   onSuccess(details)  same shape as PayPal's capture details
   */
  async function mount(options) {
    if (!options.container || !canUse()) return;
    let ready;
    try { ready = await getSetup(); }
    catch (err) { console.error('Apple Pay unavailable:', err); return; }

    const button = document.createElement('apple-pay-button');
    button.setAttribute('buttonstyle', options.buttonStyle || 'white-outline');
    button.setAttribute('type', 'donate');
    button.setAttribute('locale', 'en-US');
    button.style.cssText = '--apple-pay-button-width:100%;--apple-pay-button-height:45px;--apple-pay-button-border-radius:4px;display:block;margin-bottom:14px;';
    let busy = false;
    button.addEventListener('click', () => { if (!busy) start(); });
    options.container.replaceChildren(button);

    function start() {
      const gift = options.getGift();
      if (!gift) return;
      const { applepay, config } = ready;
      let session;
      try {
        session = new ApplePaySession(4, {
          countryCode: config.countryCode,
          currencyCode: 'USD',
          merchantCapabilities: config.merchantCapabilities,
          supportedNetworks: config.supportedNetworks,
          requiredBillingContactFields: ['postalAddress', 'name'],
          requiredShippingContactFields: ['email'],
          total: { label: FUND, type: 'final', amount: gift.amount.toFixed(2) },
        });
      } catch (err) {
        console.error('Apple Pay error:', err);
        alert('Apple Pay could not start. Please use another way to give.');
        return;
      }
      busy = true;
      options.onStart();
      const finish = () => { busy = false; options.onEnd(); };

      session.onvalidatemerchant = (event) => {
        applepay.validateMerchant({ validationUrl: event.validationURL, displayName: FUND })
          .then((r) => session.completeMerchantValidation(r.merchantSession))
          .catch((err) => {
            console.error('Apple Pay validation error:', err);
            session.abort();
            finish();
            alert('Apple Pay could not start. Please use another way to give.');
          });
      };

      session.oncancel = finish;

      session.onpaymentauthorized = async (event) => {
        let capturing = false;
        try {
          const { id } = await post('/applepay/orders', { amount: gift.amount.toFixed(2), description: gift.description });
          const email = event.payment.shippingContact && event.payment.shippingContact.emailAddress;
          await applepay.confirmOrder({
            orderId: id,
            token: event.payment.token,
            billingContact: Object.assign({}, event.payment.billingContact, email ? { emailAddress: email } : {}),
          });
          capturing = true;
          const details = await post('/applepay/orders/' + encodeURIComponent(id) + '/capture');
          session.completePayment(ApplePaySession.STATUS_SUCCESS);
          finish();
          options.container.replaceChildren();
          options.onSuccess(details);
        } catch (err) {
          console.error('Apple Pay error:', err);
          session.completePayment(ApplePaySession.STATUS_FAILURE);
          finish();
          // If the connection dropped during the charge, it may have gone through.
          alert(capturing && !err.declined
            ? 'We could not confirm whether your gift went through. Please do not try again yet. Check your card, or email info@stbarthgorillafund.org and we will look it up.'
            : 'Your gift was not completed and you were not charged. Please try another card or another way to give.');
        }
      };

      session.begin();
    }
  }

  window.FundApplePay = { mount };
})();
