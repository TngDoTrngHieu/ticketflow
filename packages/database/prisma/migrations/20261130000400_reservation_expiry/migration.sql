-- The caller must first lock the reservation row. Payment finalization uses
-- the same reservation -> inventory lock ordering.
CREATE FUNCTION lock_reservation_inventory(target_id uuid) RETURNS void
LANGUAGE sql AS $$
    SELECT FROM reservation_items item
    JOIN event_seats inventory USING (event_id, seat_id)
    WHERE item.reservation_id = target_id
    ORDER BY inventory.seat_id
    FOR UPDATE OF inventory;
$$;

CREATE FUNCTION release_reservation(target_id uuid, next_status reservation_status) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
    IF next_status IS NULL OR next_status NOT IN ('CANCELLED', 'EXPIRED') THEN
        RAISE EXCEPTION 'Invalid reservation release status';
    END IF;

    WITH released AS (
        UPDATE reservations SET status = next_status
        WHERE id = target_id AND status = 'HELD'
        RETURNING id, event_id
    )
    UPDATE event_seats inventory SET status = 'AVAILABLE', reservation_id = NULL
    FROM released, reservation_items item
    WHERE item.reservation_id = released.id AND item.event_id = released.event_id
      AND (inventory.event_id, inventory.seat_id) = (item.event_id, item.seat_id)
      AND inventory.reservation_id = released.id AND inventory.status = 'HELD';
END;
$$;

CREATE FUNCTION expire_next_reservation() RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
    target reservations%ROWTYPE;
BEGIN
    SELECT * INTO target FROM reservations
    WHERE status = 'HELD' AND expires_at <= statement_timestamp()
    ORDER BY expires_at, id
    LIMIT 1 FOR UPDATE SKIP LOCKED;

    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    PERFORM lock_reservation_inventory(target.id);
    IF clock_timestamp() >= target.expires_at THEN
        PERFORM release_reservation(target.id, 'EXPIRED');
        RETURN target.id;
    END IF;
    RETURN NULL;
END;
$$;
