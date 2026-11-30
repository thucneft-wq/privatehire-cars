// Request validation for SCRUM-29 Journey Review (overall star rating + written review).
import { z } from "zod";

export const CreateReviewBody = z.object({
  rating: z
    .number({ message: "Select an overall star rating from 1 to 5." })
    .int("Rating must be a whole number from 1 to 5.")
    .min(1, "Select an overall star rating (1–5).")
    .max(5, "Rating cannot exceed 5 stars."),
  comment: z
    .string()
    .trim()
    .min(5, "Please enter a written review (at least 5 characters).")
    .max(1000, "Written review must be 1000 characters or fewer."),
});
export type CreateReviewBody = z.infer<typeof CreateReviewBody>;
