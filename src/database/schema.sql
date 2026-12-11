CREATE TABLE IF NOT EXISTS packages (
  id VARCHAR(16) PRIMARY KEY,
  name VARCHAR(80) NOT NULL,
  price_zar INT NOT NULL,
  duration_minutes INT NOT NULL,
  photo_count INT NOT NULL,
  outfits INT NOT NULL,
  backgrounds INT NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1
);

INSERT INTO packages (id, name, price_zar, duration_minutes, photo_count, outfits, backgrounds)
VALUES
  ('1', 'Package 1', 850, 20, 7, 1, 1),
  ('2', 'Package 2', 1000, 30, 12, 2, 2),
  ('3', 'Package 3', 1300, 45, 16, 3, 3),
  ('4', 'Package 4', 1650, 60, 20, 4, 4),
  ('5', 'Package 5', 2000, 75, 25, 5, 5)
ON DUPLICATE KEY UPDATE
  name = VALUES(name),
  price_zar = VALUES(price_zar),
  duration_minutes = VALUES(duration_minutes),
  photo_count = VALUES(photo_count),
  outfits = VALUES(outfits),
  backgrounds = VALUES(backgrounds);

CREATE TABLE IF NOT EXISTS photographers (
  id CHAR(36) PRIMARY KEY,
  full_name VARCHAR(120) NOT NULL,
  email VARCHAR(160) NULL,
  phone VARCHAR(40) NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS clients (
  id CHAR(36) PRIMARY KEY,
  full_name VARCHAR(160) NOT NULL,
  email VARCHAR(160) NOT NULL,
  phone VARCHAR(40) NOT NULL,
  notes TEXT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS bookings (
  id CHAR(36) PRIMARY KEY,
  reference VARCHAR(32) NOT NULL UNIQUE,
  client_id CHAR(36) NOT NULL,
  package_id VARCHAR(16) NOT NULL,
  photographer_id CHAR(36) NULL,
  shoot_date DATE NOT NULL,
  shoot_time TIME NULL,
  duration_minutes INT NOT NULL,
  buffer_minutes INT NOT NULL DEFAULT 15,
  status ENUM(
    'pending_approval',
    'awaiting_deposit',
    'confirmed',
    'cancelled',
    'rejected',
    'completed',
    'expired'
  ) NOT NULL DEFAULT 'pending_approval',
  payment_status ENUM(
    'unpaid',
    'deposit_pending',
    'deposit_received',
    'paid_in_full',
    'unknown'
  ) NOT NULL DEFAULT 'deposit_pending',
  total_amount INT NOT NULL,
  deposit_amount INT NOT NULL,
  remaining_balance INT NOT NULL,
  customer_notes TEXT NULL,
  wants_makeup TINYINT(1) NOT NULL DEFAULT 0,
  wants_balloons TINYINT(1) NOT NULL DEFAULT 0,
  timezone VARCHAR(64) NOT NULL DEFAULT 'Africa/Johannesburg',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_bookings_client FOREIGN KEY (client_id) REFERENCES clients(id),
  CONSTRAINT fk_bookings_package FOREIGN KEY (package_id) REFERENCES packages(id),
  CONSTRAINT fk_bookings_photographer FOREIGN KEY (photographer_id) REFERENCES photographers(id)
);

CREATE TABLE IF NOT EXISTS booking_attendees (
  id CHAR(36) PRIMARY KEY,
  booking_id CHAR(36) NOT NULL,
  name VARCHAR(160) NOT NULL,
  CONSTRAINT fk_attendees_booking FOREIGN KEY (booking_id) REFERENCES bookings(id)
);

CREATE TABLE IF NOT EXISTS booking_activity (
  id CHAR(36) PRIMARY KEY,
  booking_id CHAR(36) NOT NULL,
  label VARCHAR(200) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_activity_booking FOREIGN KEY (booking_id) REFERENCES bookings(id)
);

CREATE TABLE IF NOT EXISTS payments (
  id CHAR(36) PRIMARY KEY,
  reference VARCHAR(32) NOT NULL UNIQUE,
  booking_id CHAR(36) NOT NULL,
  amount INT NOT NULL,
  currency CHAR(3) NOT NULL DEFAULT 'ZAR',
  record_status ENUM('pending', 'proof_submitted', 'verified', 'rejected') NOT NULL DEFAULT 'pending',
  method VARCHAR(40) NULL,
  payment_type VARCHAR(40) NULL,
  proof_due_at DATETIME NULL,
  upload_token_hash CHAR(64) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_payments_booking FOREIGN KEY (booking_id) REFERENCES bookings(id)
);

CREATE TABLE IF NOT EXISTS payment_proofs (
  id CHAR(36) PRIMARY KEY,
  payment_id CHAR(36) NOT NULL UNIQUE,
  file_name VARCHAR(200) NOT NULL,
  mime_type VARCHAR(80) NOT NULL,
  size_bytes INT NOT NULL,
  file_data MEDIUMBLOB NOT NULL,
  uploaded_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_proofs_payment FOREIGN KEY (payment_id) REFERENCES payments(id)
);

CREATE TABLE IF NOT EXISTS admins (
  id CHAR(36) PRIMARY KEY,
  email VARCHAR(160) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  name VARCHAR(120) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS admin_sessions (
  id CHAR(36) PRIMARY KEY,
  admin_id CHAR(36) NOT NULL,
  token_hash CHAR(64) NOT NULL UNIQUE,
  expires_at DATETIME NOT NULL,
  revoked_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_admin_sessions_admin FOREIGN KEY (admin_id) REFERENCES admins(id)
);

CREATE TABLE IF NOT EXISTS notifications (
  id CHAR(36) PRIMARY KEY,
  title VARCHAR(200) NOT NULL,
  message TEXT NOT NULL,
  type VARCHAR(80) NULL,
  category VARCHAR(40) NULL,
  booking_id CHAR(36) NULL,
  is_read TINYINT(1) NOT NULL DEFAULT 0,
  delivery_status VARCHAR(40) NULL,
  channel VARCHAR(40) NULL,
  recipient_name VARCHAR(160) NULL,
  recipient_email VARCHAR(160) NULL,
  recipient_phone VARCHAR(40) NULL,
  subject VARCHAR(200) NULL,
  outbound_body TEXT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_notifications_booking FOREIGN KEY (booking_id) REFERENCES bookings(id)
);

CREATE TABLE IF NOT EXISTS studio_settings (
  id TINYINT UNSIGNED PRIMARY KEY,
  studio_name VARCHAR(120) NOT NULL,
  whatsapp_display VARCHAR(40) NOT NULL,
  whatsapp_e164 VARCHAR(20) NOT NULL,
  address_lines TEXT NOT NULL,
  maps_query VARCHAR(200) NOT NULL,
  operating_days_label VARCHAR(80) NOT NULL,
  closed_days_label VARCHAR(80) NOT NULL,
  closed_weekdays VARCHAR(40) NOT NULL,
  open_time CHAR(5) NOT NULL,
  close_time CHAR(5) NOT NULL,
  timezone VARCHAR(64) NOT NULL,
  session_buffer_minutes INT NOT NULL,
  max_free_attendees INT NOT NULL
);

CREATE TABLE IF NOT EXISTS notification_delivery_attempts (
  id CHAR(36) PRIMARY KEY,
  notification_id CHAR(36) NOT NULL,
  channel VARCHAR(40) NULL,
  status VARCHAR(40) NOT NULL,
  error TEXT NULL,
  attempted_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_attempts_notification FOREIGN KEY (notification_id) REFERENCES notifications(id)
);
