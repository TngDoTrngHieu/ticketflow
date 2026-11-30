BEGIN;
INSERT INTO users (email_normalized, password_hash, role)
VALUES ('benchmark-admin@example.test', 'fixture-login-disabled', 'ADMIN');
INSERT INTO users (email_normalized, password_hash)
SELECT format('benchmark-%s@example.test', n), 'fixture-login-disabled' FROM generate_series(1, 2000) AS n;
INSERT INTO venues (name) VALUES ('TicketFlow k6 fixture');
INSERT INTO venue_seats (venue_id, section, row_label, seat_number)
SELECT id, 'Bench', 'A', n::text FROM venues CROSS JOIN generate_series(1, 2000) AS n;
INSERT INTO events (venue_id, title, status, sale_starts_at, sale_ends_at, starts_at, price_minor, currency, created_by)
SELECT venues.id, 'TicketFlow k6 fixture', 'PUBLISHED', now() - INTERVAL '1 hour', now() + INTERVAL '2 hours',
       now() + INTERVAL '3 hours', 100000, 'VND', users.id
FROM venues CROSS JOIN users WHERE role = 'ADMIN';
INSERT INTO event_seats (event_id, seat_id, venue_id)
SELECT events.id, venue_seats.id, venue_seats.venue_id FROM events JOIN venue_seats ON venue_seats.venue_id = events.venue_id;
COMMIT;
SELECT json_build_object(
  'eventId', (SELECT id FROM events),
  'seatIds', (SELECT json_agg(id ORDER BY seat_number::int) FROM venue_seats),
  'buyerIds', (SELECT json_agg(id ORDER BY email_normalized) FROM users WHERE role = 'BUYER')
);
