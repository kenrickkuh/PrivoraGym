'use strict';
const path = require('path');
const fs = require('fs');

// Minimal .env loader (no dependency). Real environment variables win.
const envFile = path.join(__dirname, '..', '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const env = process.env;
const isProd = env.NODE_ENV === 'production';

const config = {
  isProd,
  // Shows stored emails (verification/reset links) in the app when SMTP is not configured. Never enable on the real live site.
  devTools: !isProd || env.SHOW_DEV_OUTBOX === 'true',
  port: Number(env.PORT || 3000),
  appUrl: (env.APP_URL || env.RENDER_EXTERNAL_URL || `http://localhost:${env.PORT || 3000}`).replace(/\/$/, ''),
  dbPath: env.DB_PATH || path.join(__dirname, '..', 'data', 'privora.db'),
  uploadsDir: env.UPLOADS_DIR || path.join(__dirname, '..', 'data', 'uploads'),
  timezone: env.TIMEZONE || 'Europe/Brussels',
  currency: 'eur',
  sampleData: env.SAMPLE_DATA !== 'false',

  stripe: {
    secretKey: env.STRIPE_SECRET_KEY || '',
    webhookSecret: env.STRIPE_WEBHOOK_SECRET || '',
  },
  // Sandbox payments: a clearly labelled TEST MODE used only when Stripe is not configured.
  // Never available in production unless explicitly enabled.
  allowTestPayments: env.ALLOW_TEST_PAYMENTS
    ? env.ALLOW_TEST_PAYMENTS === 'true'
    : !isProd,

  smtp: {
    host: env.SMTP_HOST || '',
    port: Number(env.SMTP_PORT || 587),
    user: env.SMTP_USER || '',
    pass: env.SMTP_PASS || '',
    from: env.MAIL_FROM || 'PRIVORA <no-reply@privora.be>',
  },

  access: {
    deviceKey: env.ACCESS_DEVICE_KEY || '',
  },

  admin: {
    email: env.ADMIN_EMAIL || 'admin@privora.be',
    password: env.ADMIN_PASSWORD || 'PrivoraAdmin!2026',
  },
};

config.paymentProvider = config.stripe.secretKey
  ? 'stripe'
  : config.allowTestPayments ? 'test' : 'none';
config.paymentMode = config.stripe.secretKey
  ? (config.stripe.secretKey.startsWith('sk_live_') ? 'live' : 'test')
  : 'test';

module.exports = config;
