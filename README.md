# AUTO RA

Mobile-first MVP for Lagos food vendors. It includes signup, WhatsApp password connection, a Meta WhatsApp webhook bot, and a per-vendor dashboard.

## Run locally

Requires Node.js 18+.

```sh
npm install
npm start
```

Open `http://localhost:3000/signup`.

## Environment

- `META_WHATSAPP_TOKEN`: WhatsApp Cloud API permanent/access token.
- `META_PHONE_NUMBER_ID`: WhatsApp Business phone number ID used for outbound messages.
- `META_WEBHOOK_VERIFY_TOKEN`: token used by Meta when subscribing the webhook.
- `PORT`: optional server port (Render provides this automatically).

Set the webhook URL to `https://YOUR-HOST/webhooks/whatsapp`. Subscribe to `messages`.

## Meta setup

Create a Meta app, add WhatsApp, configure the Cloud API token and phone number ID, subscribe the webhook, and approve the required WhatsApp and message permissions for the app/vendor account. Real Meta OAuth can be added by redirecting the permission step to Facebook Login and exchanging the code for a token; this MVP's permission screen is the consent UI and stores the vendor as connected locally.

Passwords are 6 digits, expire after 10 minutes, and resend is limited to once per 30 seconds. Vendor data is stored separately in `data/vendors/<shop-id>.json`.
