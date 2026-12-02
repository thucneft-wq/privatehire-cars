-- PrivateHire Cars — MySQL 8 schema (Staff Portal + Customer app)
-- Charset utf8mb4 / utf8mb4_unicode_ci, InnoDB. All DATETIME values are stored in UTC.
-- Run via `npm run db:reset` (drops and recreates the database, then seeds it).

CREATE TABLE staff (
  id            INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  full_name     VARCHAR(100) NOT NULL,
  email         VARCHAR(254) NOT NULL UNIQUE,
  password_hash VARCHAR(100) NOT NULL,
  created_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE customers (
  id               INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  full_name        VARCHAR(100) NOT NULL,
  email            VARCHAR(254) NOT NULL UNIQUE,      -- always stored trimmed + lowercase
  phone            VARCHAR(30)  NULL,
  phone_normalized VARCHAR(30)  NULL,                  -- canonicalized digits for caller search (SCRUM-106)
  home_address     VARCHAR(255) NULL,
  card_last4       CHAR(4)      NULL,                  -- never the full card number, never the CVV
  password_hash    VARCHAR(100) NOT NULL,
  email_verified_at DATETIME NULL,                     -- NULL until the emailed one-time code is entered
  created_at       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_customers_phone_norm (phone_normalized)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One active email-verification code per customer (6 digits, stored hashed).
CREATE TABLE email_verifications (
  customer_id  INT UNSIGNED PRIMARY KEY,
  code_hash    CHAR(64)     NOT NULL,               -- HMAC-SHA256 of the code, never the code itself
  expires_at   DATETIME     NOT NULL,
  attempts     TINYINT UNSIGNED NOT NULL DEFAULT 0, -- wrong entries for this code
  last_sent_at DATETIME     NOT NULL,
  FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Forgot password (SCRUM-65): one active 4-digit code per customer, then a one-time reset token.
-- Also created at startup (CREATE TABLE IF NOT EXISTS) for databases made before this table existed.
CREATE TABLE password_resets (
  customer_id      INT UNSIGNED PRIMARY KEY,
  code_hash        CHAR(64)     NOT NULL,           -- HMAC-SHA256 of the code
  expires_at       DATETIME     NOT NULL,
  attempts         TINYINT UNSIGNED NOT NULL DEFAULT 0,
  last_sent_at     DATETIME     NOT NULL,
  token_hash       CHAR(64)     NULL,               -- set once the right code is entered
  token_expires_at DATETIME     NULL,
  FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE bookings (
  id                  INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  booking_ref         VARCHAR(20)  NOT NULL UNIQUE,    -- e.g. PHC-24051
  customer_id         INT UNSIGNED NOT NULL,
  service_name        VARCHAR(60)  NOT NULL,           -- e.g. 'Airport Transfer'
  pickup_location     VARCHAR(255) NOT NULL,
  destination         VARCHAR(255) NOT NULL,
  pickup_lat          DECIMAL(9,6) NULL,
  pickup_lng          DECIMAL(9,6) NULL,
  destination_lat     DECIMAL(9,6) NULL,
  destination_lng     DECIMAL(9,6) NULL,
  estimated_distance_miles DECIMAL(6,2) NULL,
  estimated_duration_minutes SMALLINT UNSIGNED NULL,
  journey_datetime    DATETIME     NOT NULL,
  passenger_count     TINYINT UNSIGNED NOT NULL,
  vehicle_size        VARCHAR(40)  NOT NULL,           -- e.g. 'Seven-Seater'
  status              ENUM('SAVED','PAID') NOT NULL DEFAULT 'SAVED',
  journey_status      ENUM('CONFIRMED','CANCELLED','COMPLETED') NOT NULL DEFAULT 'CONFIRMED',
  booking_channel     ENUM('ONLINE','TELEPHONE','IN_PERSON') NOT NULL DEFAULT 'ONLINE',
  staff_id            INT UNSIGNED NULL,
  idempotency_key     VARCHAR(64)  NULL,
  assigned_vehicle_id INT UNSIGNED NULL,
  assigned_driver_id  INT UNSIGNED NULL,
  hold_expires_at     DATETIME     NULL,               -- UTC expiry for unpaid SAVED holds (15 min TTL)
  fare_pence          INT UNSIGNED NULL,               -- current confirmed fare in pence
  pricing_model       ENUM('FLAT_V1','DISTANCE_V2') NOT NULL DEFAULT 'FLAT_V1',
  pricing_snapshot_json TEXT NULL,
  original_fare_pence INT UNSIGNED NULL,               -- original paid fare in pence before amendments
  discount_pence      INT UNSIGNED NULL,               -- online discount in pence, frozen at payment
  voucher_code        VARCHAR(32)  NULL,               -- optional simulated loyalty voucher code (e.g. LOYAL10)
  voucher_discount_pence INT UNSIGNED NULL,            -- simulated voucher discount in pence
  payment_collection_mode ENUM('ONLINE','COUNTER_CASH','COUNTER_CARD','PAY_DRIVER') NOT NULL DEFAULT 'ONLINE',
  notify_phone        VARCHAR(30)  NULL,
  notification_method ENUM('EMAIL','SMS') NULL,
  notify_email        VARCHAR(254) NULL,
  email_confirmation_status ENUM('SENT','FAILED','SKIPPED_TEST_DOMAIN','REDIRECTED_TEST_MODE','PENDING') NULL,
  email_confirmation_provider VARCHAR(20) NULL,
  sms_arrival_status  ENUM('SCHEDULED_SIMULATED','NOT_SELECTED') NULL,
  driver_arrival_notified_at DATETIME NULL,            -- UTC timestamp when staff triggered simulated driver arrival SMS
  driver_arrival_sent_by_staff_id INT UNSIGNED NULL,   -- Staff member who triggered simulated driver arrival SMS
  driver_arrival_read_at DATETIME NULL,                -- UTC timestamp when customer read the alert
  payment_method      VARCHAR(30)  NULL,
  payment_card_last4  CHAR(4)      NULL,
  payment_ref         VARCHAR(20)  NULL,               -- e.g. TXN-48213
  paid_at             DATETIME     NULL,               -- UTC
  completed_at        DATETIME     NULL,               -- UTC timestamp when staff marked journey COMPLETED
  completed_by_staff_id INT UNSIGNED NULL,             -- Staff member who recorded completion
  created_at          DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_bookings_customer_idempotency (customer_id, idempotency_key),
  FOREIGN KEY (customer_id) REFERENCES customers(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE enquiries (
  id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,   -- displayed as ENQ-000001
  customer_id INT UNSIGNED NOT NULL,
  type        ENUM('GENERAL','TRIP') NOT NULL,
  booking_id  INT UNSIGNED NULL,                         -- required for TRIP, NULL for GENERAL (enforced in services)
  subject     VARCHAR(120)  NOT NULL,
  message     VARCHAR(2000) NOT NULL,
  status      ENUM('AWAITING','RESOLVED') NOT NULL DEFAULT 'AWAITING',
  contact_name  VARCHAR(100) NULL,                       -- SCRUM-95 form fields (NULL for older enquiries)
  contact_email VARCHAR(254) NULL,
  contact_phone VARCHAR(30)  NULL,
  category      VARCHAR(80)  NULL,
  trip_snapshot JSON         NULL,                       -- planned trip when there is no saved booking
  created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (customer_id) REFERENCES customers(id),
  FOREIGN KEY (booking_id)  REFERENCES bookings(id),
  INDEX idx_enquiries_status_created (status, created_at),
  INDEX idx_enquiries_type (type)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE enquiry_responses (
  id                INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  enquiry_id        INT UNSIGNED NOT NULL,
  staff_id          INT UNSIGNED NOT NULL,
  client_request_id CHAR(36)     NOT NULL UNIQUE,     -- UUID generated by the frontend, prevents double sends
  subject           VARCHAR(150) NOT NULL,
  body              TEXT         NOT NULL,
  intended_to       VARCHAR(254) NOT NULL,            -- the customer's real email
  delivered_to      VARCHAR(254) NULL,                -- actual recipient (differs in test mode)
  provider          ENUM('EMAILJS','SMTP','MOCK') NOT NULL,
  test_mode         BOOLEAN      NOT NULL,
  send_status       ENUM('PENDING','SENT','FAILED') NOT NULL DEFAULT 'PENDING',
  attempt_count     TINYINT UNSIGNED NOT NULL DEFAULT 0,
  error_message     VARCHAR(500) NULL,
  created_at        DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  sent_at           DATETIME NULL,
  customer_read_at  DATETIME NULL,
  FOREIGN KEY (enquiry_id) REFERENCES enquiries(id),
  FOREIGN KEY (staff_id)   REFERENCES staff(id),
  INDEX idx_responses_enquiry (enquiry_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE enquiry_status_history (
  id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  enquiry_id  INT UNSIGNED NOT NULL,
  from_status ENUM('AWAITING','RESOLVED') NOT NULL,
  to_status   ENUM('AWAITING','RESOLVED') NOT NULL,
  changed_by  INT UNSIGNED NULL,                      -- staff_id; NULL when changed automatically
  reason      ENUM('MANUAL','AUTO_AFTER_RESPONSE') NOT NULL,
  changed_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (enquiry_id) REFERENCES enquiries(id),
  FOREIGN KEY (changed_by) REFERENCES staff(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE login_attempts (
  scope        ENUM('STAFF','CUSTOMER') NOT NULL,
  email        VARCHAR(254) NOT NULL,
  fail_count   TINYINT UNSIGNED NOT NULL DEFAULT 0,
  locked_until DATETIME NULL,
  PRIMARY KEY (scope, email)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Simulated caller telephone OTP & session-bound verification grants (SCRUM-107).
-- Completely independent from email_verifications / email_verified_at.
CREATE TABLE caller_verifications (
  staff_id         INT UNSIGNED PRIMARY KEY,
  customer_id      INT UNSIGNED NULL,
  phone_normalized VARCHAR(30)  NOT NULL,
  session_iat_ms   BIGINT UNSIGNED NOT NULL,
  session_token_id VARCHAR(64)  NOT NULL DEFAULT '',
  code_hash        CHAR(64)     NULL,
  expires_at       DATETIME     NULL,
  attempts         TINYINT UNSIGNED NOT NULL DEFAULT 0,
  invalidated_at   DATETIME     NULL,
  verified_at      DATETIME     NULL,
  updated_at       DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (staff_id)    REFERENCES staff(id) ON DELETE CASCADE,
  FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Fleet vehicles (SCRUM-60, BD-01: INACTIVE by default).
CREATE TABLE vehicles (
  id                      INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  registration_number     VARCHAR(20) NOT NULL,
  registration_normalized VARCHAR(20) NOT NULL UNIQUE,
  make                    VARCHAR(60) NOT NULL,
  model                   VARCHAR(60) NOT NULL,
  colour                  VARCHAR(40) NOT NULL,
  passenger_capacity      TINYINT UNSIGNED NOT NULL,
  vehicle_category        ENUM('standard','seven-seater') NOT NULL DEFAULT 'standard',
  status                  ENUM('ACTIVE','INACTIVE') NOT NULL DEFAULT 'INACTIVE',
  created_at              DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Fleet drivers (SCRUM-61, BD-01: INACTIVE by default).
CREATE TABLE drivers (
  id                 INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  full_name          VARCHAR(100) NOT NULL,
  phone              VARCHAR(30)  NOT NULL,
  phone_normalized   VARCHAR(30)  NOT NULL,
  email              VARCHAR(254) NOT NULL,
  licence_number     VARCHAR(40)  NOT NULL,
  licence_normalized VARCHAR(40)  NOT NULL UNIQUE,
  status             ENUM('ACTIVE','INACTIVE') NOT NULL DEFAULT 'INACTIVE',
  created_at         DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Customer overall journey reviews (SCRUM-29: one review per completed booking).
CREATE TABLE IF NOT EXISTS journey_reviews (
  id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  booking_id  INT UNSIGNED NOT NULL UNIQUE,
  customer_id INT UNSIGNED NOT NULL,
  rating      TINYINT UNSIGNED NOT NULL,
  comment     VARCHAR(1000) NOT NULL,
  created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (booking_id)  REFERENCES bookings(id)  ON DELETE CASCADE,
  FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Paid booking amendment settlements (DEC-02: additional simulated payments & simulated refunds).
CREATE TABLE IF NOT EXISTS booking_settlements (
  id                  INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  booking_id          INT UNSIGNED NOT NULL,
  customer_id         INT UNSIGNED NOT NULL,
  settlement_ref      VARCHAR(32)  NOT NULL UNIQUE,
  idempotency_key     VARCHAR(64)  NOT NULL,
  tx_type             ENUM('ADDITIONAL_PAYMENT','SIMULATED_REFUND') NOT NULL,
  status              ENUM('SUCCEEDED','FAILED') NOT NULL,
  amount_pence        INT UNSIGNED NOT NULL,
  payment_method      VARCHAR(30)  NULL,
  card_last4          CHAR(4)      NULL,
  previous_fare_pence INT UNSIGNED NOT NULL,
  revised_fare_pence  INT UNSIGNED NOT NULL,
  created_at          DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_booking_settlement_idempotency (booking_id, idempotency_key),
  FOREIGN KEY (booking_id)  REFERENCES bookings(id)  ON DELETE CASCADE,
  FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
