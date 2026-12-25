-- This read-only post-run check must return zero rows.
SELECT 'held_inventory_mismatch' AS invariant, hold.id::text AS entity
FROM reservations hold
LEFT JOIN reservation_items item ON item.reservation_id = hold.id
LEFT JOIN event_seats seat ON (seat.event_id, seat.seat_id) = (item.event_id, item.seat_id)
WHERE hold.status = 'HELD'
GROUP BY hold.id
HAVING count(item.seat_id) NOT BETWEEN 1 AND 4
    OR count(*) FILTER (WHERE seat.status = 'HELD' AND seat.reservation_id = hold.id) <> count(item.seat_id)
UNION ALL
SELECT 'inventory_points_to_inactive_hold', seat.event_id || '/' || seat.seat_id
FROM event_seats seat JOIN reservations hold ON hold.id = seat.reservation_id
WHERE hold.status <> 'HELD'
UNION ALL
SELECT 'confirmed_reservation_mismatch', hold.id::text
FROM reservations hold
LEFT JOIN bookings booking ON booking.reservation_id = hold.id
LEFT JOIN payments payment ON payment.reservation_id = hold.id
WHERE (hold.status = 'CONFIRMED') <> (booking.id IS NOT NULL)
   OR (booking.id IS NOT NULL AND payment.status IS DISTINCT FROM 'SUCCEEDED')
   OR (booking.id IS NULL AND payment.status = 'SUCCEEDED')
UNION ALL
SELECT 'booking_ticket_or_outbox_mismatch', booking.id::text
FROM bookings booking
WHERE (SELECT count(*) FROM tickets WHERE booking_id = booking.id) <>
      (SELECT count(*) FROM reservation_items WHERE reservation_id = booking.reservation_id)
   OR NOT EXISTS (SELECT FROM outbox_events event
      WHERE event.event_type = 'booking.confirmed.v1' AND event.aggregate_id = booking.id
        AND event.payload = jsonb_build_object('bookingId', booking.id, 'eventId', booking.event_id))
UNION ALL
SELECT 'sold_inventory_mismatch', inventory.event_id || '/' || inventory.seat_id
FROM event_seats inventory
LEFT JOIN tickets ticket ON (ticket.event_id, ticket.seat_id) = (inventory.event_id, inventory.seat_id)
  AND ticket.revoked_at IS NULL
WHERE (inventory.status = 'SOLD') <> (ticket.id IS NOT NULL)
UNION ALL
SELECT 'ticket_refund_mismatch', ticket.id::text
FROM tickets ticket LEFT JOIN ticket_refunds refund ON refund.ticket_id = ticket.id
JOIN reservation_items item ON (item.event_id, item.reservation_id, item.seat_id)
  = (ticket.event_id, ticket.reservation_id, ticket.seat_id)
LEFT JOIN ticket_check_ins admission ON admission.ticket_id = ticket.id
WHERE ticket.revoked_at IS DISTINCT FROM refund.refunded_at
   OR (refund.ticket_id IS NOT NULL AND (refund.amount_minor <> item.price_minor OR admission.ticket_id IS NOT NULL))
UNION ALL
SELECT 'refund_payment_mismatch', payment.id::text
FROM payments payment
LEFT JOIN payment_refunds refund ON refund.payment_id = payment.id
WHERE (payment.status = 'REFUNDED') <> (refund.id IS NOT NULL)
   OR (refund.id IS NOT NULL AND refund.amount_minor <> payment.amount_minor)
UNION ALL
SELECT 'incomplete_idempotency_record', operation || '/' || key
FROM idempotency_keys WHERE status_code IS NULL OR response_json IS NULL
UNION ALL
SELECT 'notification_booking_mismatch', notification.id::text
FROM notifications notification JOIN bookings booking ON booking.id = notification.booking_id
JOIN reservations hold ON hold.id = booking.reservation_id
WHERE notification.event_id <> booking.event_id OR notification.user_id <> hold.user_id;
