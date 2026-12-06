-- 0035_notification_outbox (down)

DROP TRIGGER IF EXISTS notification_outbox_no_truncate ON notification_outbox;
DROP TRIGGER IF EXISTS notification_outbox_no_delete ON notification_outbox;
DROP TRIGGER IF EXISTS notification_outbox_enforce_update ON notification_outbox;
DROP FUNCTION IF EXISTS notification_outbox_enforce_update();
DROP TABLE IF EXISTS notification_outbox;
