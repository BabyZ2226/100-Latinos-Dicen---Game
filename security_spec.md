# Security Specification: 100 Latinos Dicen Multiplayer

## Data Invariants
1. A room must have a unique 6-character code.
2. Only the host can transition the room from `waiting` to `playing` or `finished`.
3. Scores and round state must be numeric and non-negative.
4. `revealedIndices` must be a list of numbers representing the answers correctly guessed.
5. All updates must be authorized by being a member of the room (in the `members` list).
6. Security rules must prevent "popping" scores (setting them directly to high values) without valid state transitions (though in this manual mode, we trust the host/presenter to manage state, but we can still enforce basic type and size checks).

## The Dirty Dozen Payloads (Attempts to bypass security)
1. Creating a room without being signed in.
2. Updating someone else's room without being in the `members` list.
3. Changing the `hostId` of an existing room.
4. Setting scores to negative values.
5. Injecting 1MB of garbage data into the `code` field.
6. Spoofing `updatedAt` with a client-side timestamp instead of `request.time`.
7. Direct score injection by a non-member.
8. Deleting a room if you are not the host.
9. Joining a room by adding yourself to `members` without being signed in.
10. Changing the `status` from `finished` back to `waiting`.
11. Adding non-numeric values to `revealedIndices`.
12. Setting `currentRound` to a massive number beyond the available questions.

## Test Strategy (Conceptual)
Verify that each of the above payloads results in `PERMISSION_DENIED`.
