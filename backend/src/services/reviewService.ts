// SCRUM-29 Journey Review persistence & eligibility service.
// Enforces owner-only access, journey_status === 'COMPLETED', and DB-unique one-review-per-booking.
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { pool } from "../db.js";
import { AppError } from "../errors.js";
import type { CreateReviewBody } from "../validation/reviews.js";

export interface JourneyReview {
  id: number;
  bookingRef: string;
  rating: number;
  comment: string;
  createdAt: Date;
}

interface ReviewRow extends RowDataPacket {
  id: number;
  booking_ref: string;
  rating: number;
  comment: string;
  created_at: Date;
}

interface BookingEligibilityRow extends RowDataPacket {
  id: number;
  booking_ref: string;
  journey_status: "CONFIRMED" | "CANCELLED" | "COMPLETED";
}

let tableReady: Promise<unknown> | null = null;
export const ensureJourneyReviewsTable = () =>
  (tableReady ??= pool
    .query(
      `CREATE TABLE IF NOT EXISTS journey_reviews (
        id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        booking_id  INT UNSIGNED NOT NULL UNIQUE,
        customer_id INT UNSIGNED NOT NULL,
        rating      TINYINT UNSIGNED NOT NULL,
        comment     VARCHAR(1000) NOT NULL,
        created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (booking_id)  REFERENCES bookings(id)  ON DELETE CASCADE,
        FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    )
    .catch((err) => {
      tableReady = null;
      throw err;
    }));

const toReview = (r: ReviewRow): JourneyReview => ({
  id: r.id,
  bookingRef: r.booking_ref,
  rating: r.rating,
  comment: r.comment,
  createdAt: r.created_at,
});

export async function getJourneyReview(
  customerId: number,
  ref: string,
): Promise<{ review: JourneyReview | null; canReview: boolean; reviewBlockReason: string | null }> {
  await ensureJourneyReviewsTable();
  const [bookingRows] = await pool.execute<BookingEligibilityRow[]>(
    `SELECT id, booking_ref, journey_status FROM bookings WHERE booking_ref = ? AND customer_id = ? LIMIT 1`,
    [ref, customerId],
  );
  if (bookingRows.length === 0) throw new AppError("NOT_FOUND", "Booking not found.");

  const booking = bookingRows[0];
  const [reviewRows] = await pool.execute<ReviewRow[]>(
    `SELECT r.id, b.booking_ref, r.rating, r.comment, r.created_at
     FROM journey_reviews r
     JOIN bookings b ON b.id = r.booking_id
     WHERE r.booking_id = ? AND r.customer_id = ?
     LIMIT 1`,
    [booking.id, customerId],
  );

  if (reviewRows.length > 0) {
    return {
      review: toReview(reviewRows[0]),
      canReview: false,
      reviewBlockReason: "You have already submitted a review for this booking.",
    };
  }

  if (booking.journey_status !== "COMPLETED") {
    return {
      review: null,
      canReview: false,
      reviewBlockReason: "Only completed journeys can be reviewed.",
    };
  }

  return { review: null, canReview: true, reviewBlockReason: null };
}

export async function submitJourneyReview(
  customerId: number,
  ref: string,
  body: CreateReviewBody,
): Promise<JourneyReview> {
  await ensureJourneyReviewsTable();
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const [bookingRows] = await conn.execute<BookingEligibilityRow[]>(
      `SELECT id, booking_ref, journey_status FROM bookings WHERE booking_ref = ? AND customer_id = ? LIMIT 1 FOR UPDATE`,
      [ref, customerId],
    );
    if (bookingRows.length === 0) {
      await conn.rollback();
      throw new AppError("NOT_FOUND", "Booking not found.");
    }

    const booking = bookingRows[0];
    if (booking.journey_status !== "COMPLETED") {
      await conn.rollback();
      throw new AppError("CONFLICT", "Only completed journeys can be reviewed.");
    }

    const [existing] = await conn.execute<RowDataPacket[]>(
      "SELECT id FROM journey_reviews WHERE booking_id = ? LIMIT 1",
      [booking.id],
    );
    if (existing.length > 0) {
      await conn.rollback();
      throw new AppError("CONFLICT", "A review has already been submitted for this booking.");
    }

    let insertId = 0;
    try {
      const [res] = await conn.execute<ResultSetHeader>(
        `INSERT INTO journey_reviews (booking_id, customer_id, rating, comment) VALUES (?, ?, ?, ?)`,
        [booking.id, customerId, body.rating, body.comment],
      );
      insertId = res.insertId;
    } catch (err) {
      if ((err as { code?: string }).code === "ER_DUP_ENTRY") {
        await conn.rollback();
        throw new AppError("CONFLICT", "A review has already been submitted for this booking.");
      }
      throw err;
    }

    const [rows] = await conn.execute<ReviewRow[]>(
      `SELECT r.id, b.booking_ref, r.rating, r.comment, r.created_at
       FROM journey_reviews r JOIN bookings b ON b.id = r.booking_id
       WHERE r.id = ?`,
      [insertId],
    );
    await conn.commit();
    return toReview(rows[0]);
  } catch (err) {
    await conn.rollback().catch(() => undefined);
    throw err;
  } finally {
    conn.release();
  }
}
