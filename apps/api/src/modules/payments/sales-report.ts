export type SalesReportQuery = { limit: number; search: string; cursor?: string };

type SalesFigures = {
  seatCapacity: number;
  soldTickets: number;
  checkedInTickets: number;
  confirmedBookings: number;
  revenueMinor: string;
};

type EventSales = SalesFigures & { id: string; title: string; venueName: string; startsAt: string };

export type SalesReportRows = { summary: SalesFigures & { events: number }; items: EventSales[] };

export const salesReportSql = `WITH matched AS MATERIALIZED (
  SELECT event.id, event.title, event.starts_at, venue.name AS venue_name
  FROM events event JOIN venues venue ON venue.id = event.venue_id
  WHERE event.status = 'PUBLISHED' AND ($1 = '' OR strpos(lower(event.title), lower($1)) > 0
    OR strpos(lower(venue.name), lower($1)) > 0)
), inventory AS (
  SELECT seat.event_id, count(*)::int AS capacity
  FROM event_seats seat JOIN matched event ON event.id = seat.event_id
  GROUP BY seat.event_id
), paid_bookings AS MATERIALIZED (
  SELECT booking.id, booking.event_id, payment.amount_minor
  FROM bookings booking JOIN matched event ON event.id = booking.event_id
  JOIN payments payment ON payment.id = booking.payment_id AND payment.status = 'SUCCEEDED'
), refunded AS (
  SELECT booking.id, sum(refund.amount_minor) AS amount
  FROM paid_bookings booking JOIN tickets ticket ON ticket.booking_id = booking.id
  JOIN ticket_refunds refund ON refund.ticket_id = ticket.id
  GROUP BY booking.id
), receipts AS (
  SELECT booking.event_id, count(*)::int AS bookings, sum(booking.amount_minor - COALESCE(refunded.amount, 0)) AS revenue
  FROM paid_bookings booking LEFT JOIN refunded ON refunded.id = booking.id GROUP BY booking.event_id
), admissions AS (
  SELECT booking.event_id, count(*)::int AS sold, count(check_in.ticket_id)::int AS checked_in
  FROM paid_bookings booking JOIN tickets ticket ON ticket.booking_id = booking.id AND ticket.revoked_at IS NULL
  LEFT JOIN ticket_check_ins check_in ON check_in.ticket_id = ticket.id
  GROUP BY booking.event_id
), reports AS MATERIALIZED (
  SELECT event.id, event.title, event.venue_name AS "venueName", event.starts_at AS "startsAt",
    COALESCE(inventory.capacity, 0) AS "seatCapacity", COALESCE(admissions.sold, 0) AS "soldTickets",
    COALESCE(admissions.checked_in, 0) AS "checkedInTickets", COALESCE(receipts.bookings, 0) AS "confirmedBookings",
    COALESCE(receipts.revenue, 0) AS revenue
  FROM matched event LEFT JOIN inventory ON inventory.event_id = event.id
  LEFT JOIN receipts ON receipts.event_id = event.id LEFT JOIN admissions ON admissions.event_id = event.id
), report_page AS (
  SELECT id, title, "venueName", "startsAt", "seatCapacity", "soldTickets", "checkedInTickets", "confirmedBookings",
    revenue::text AS "revenueMinor"
  FROM reports WHERE $2::uuid IS NULL OR ("startsAt", id) < (SELECT starts_at, id FROM matched WHERE id = $2)
  ORDER BY "startsAt" DESC, id DESC LIMIT $3
)
SELECT (SELECT jsonb_build_object('events', count(*), 'seatCapacity', COALESCE(sum("seatCapacity"), 0),
  'soldTickets', COALESCE(sum("soldTickets"), 0), 'checkedInTickets', COALESCE(sum("checkedInTickets"), 0),
  'confirmedBookings', COALESCE(sum("confirmedBookings"), 0), 'revenueMinor', COALESCE(sum(revenue), 0)::text) FROM reports) AS summary,
  COALESCE((SELECT jsonb_agg(report_page ORDER BY "startsAt" DESC, id DESC) FROM report_page), '[]'::jsonb) AS items`;
