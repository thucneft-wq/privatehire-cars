// Non-destructive unit tests for Task 06 Journey Review validation (SCRUM-29).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { CreateReviewBody } from "../src/validation/reviews.js";

describe("Task 06 journey review validation", () => {
  it("accepts valid overall star ratings (1-5) and written comments", () => {
    assert.equal(CreateReviewBody.safeParse({ rating: 5, comment: "Punctual driver and spotless car." }).success, true);
    assert.equal(CreateReviewBody.safeParse({ rating: 1, comment: "Delayed pickup at terminal." }).success, true);
  });

  it("rejects out-of-range ratings, non-integer ratings, and empty/short comments", () => {
    assert.equal(CreateReviewBody.safeParse({ rating: 0, comment: "Valid comment text." }).success, false);
    assert.equal(CreateReviewBody.safeParse({ rating: 6, comment: "Valid comment text." }).success, false);
    assert.equal(CreateReviewBody.safeParse({ rating: 4.5, comment: "Valid comment text." }).success, false);
    assert.equal(CreateReviewBody.safeParse({ rating: 5, comment: "   " }).success, false);
    assert.equal(CreateReviewBody.safeParse({ rating: 5, comment: "ok" }).success, false);
  });
});
