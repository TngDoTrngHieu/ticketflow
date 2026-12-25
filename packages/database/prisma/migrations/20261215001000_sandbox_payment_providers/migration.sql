ALTER TABLE payments
  DROP CONSTRAINT payments_provider_check,
  ADD CONSTRAINT payments_provider_check CHECK (provider IN ('simulator', 'momo', 'vnpay')),
  ADD COLUMN checkout_url text;

ALTER TABLE payment_webhook_events
  DROP CONSTRAINT payment_webhook_events_provider_check,
  ADD CONSTRAINT payment_webhook_events_provider_check CHECK (provider IN ('simulator', 'momo', 'vnpay'));
ALTER TYPE payment_status ADD VALUE 'REFUND_PENDING';

