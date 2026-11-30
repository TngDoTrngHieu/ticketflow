WITH violations AS (
  SELECT count(*) AS soldWithoutTicket FROM event_seats s
  WHERE (s.status = 'SOLD') <> EXISTS (
    SELECT FROM tickets t WHERE t.event_id = s.event_id AND t.seat_id = s.seat_id)
), booking_errors AS (
  SELECT count(*) AS inconsistentBookings FROM bookings b
  JOIN reservations r ON r.id = b.reservation_id JOIN payments p ON p.id = b.payment_id
  WHERE r.status <> 'CONFIRMED' OR p.status <> 'SUCCEEDED'
     OR (SELECT count(*) FROM tickets t WHERE t.booking_id = b.id) <>
        (SELECT count(*) FROM reservation_items i WHERE i.reservation_id = b.reservation_id)
     OR (SELECT count(*) FROM outbox_events o WHERE o.aggregate_id = b.id
         AND o.event_type = 'booking.confirmed.v1') <> 1
), notification_errors AS (
  SELECT count(*) AS duplicateNotifications FROM (
    SELECT user_id, booking_id, kind FROM notifications
    GROUP BY user_id, booking_id, kind HAVING count(*) > 1
  ) duplicates
)
SELECT json_build_object(
  'reservations', (SELECT count(*) FROM reservations),
  'held', (SELECT count(*) FROM event_seats WHERE status = 'HELD'),
  'sold', (SELECT count(*) FROM event_seats WHERE status = 'SOLD'),
  'tickets', (SELECT count(*) FROM tickets),
  'bookings', (SELECT count(*) FROM bookings),
  'notifications', (SELECT count(*) FROM notifications),
  'pendingSimulator', (SELECT count(*) FROM simulator_results WHERE delivered_at IS NULL),
  'pendingOutbox', (SELECT count(*) FROM outbox_events WHERE published_at IS NULL),
  'overdue', (SELECT count(*) FROM reservations WHERE status = 'HELD' AND expires_at <= statement_timestamp()),
  'oldestOverdueSeconds', (SELECT coalesce(extract(epoch FROM max(statement_timestamp() - expires_at)), 0)
                          FROM reservations WHERE status = 'HELD' AND expires_at <= statement_timestamp()),
  'soldTicketMismatches', (SELECT soldWithoutTicket FROM violations),
  'inconsistentBookings', (SELECT inconsistentBookings FROM booking_errors),
  'duplicateNotifications', (SELECT duplicateNotifications FROM notification_errors)
);
